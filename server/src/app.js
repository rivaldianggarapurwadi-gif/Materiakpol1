// HTTP server: JSON API, admin login, resumable (tus) uploads, and static files when no reverse proxy is used.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { Server as TusServer } from '@tus/server';
import { FileStore } from '@tus/file-store';
import { config } from './config.js';
import { db, items, toApi, enqueue, uid, now, ID_RE } from './db.js';
import { placeFile, kindOf, itemKind, trashItem, diskFree } from './storage.js';
import { bucketEnabled, deleteObject, readObject } from './bucket.js';
import { capMaster } from './hls-cap.js';
import { aiEnabled, quizStore, generateQuestions, mergeQuestions, noNewReason, quizModel, QuizAiError, MAX_CHARS, MAX_PER_FILE, generateEssays, mergeEssays, MAX_ESSAYS_PER_FILE } from './ai-quiz.js';
import { track, stats } from './stats.js';
import { userSend, userThread, inbox, adminThread, adminReply, adminSetStatus, HelpError } from './messages.js';
import { listTugas, setDone, saveTugas, deleteTugas, remindTugas, closeTugas, setPublished, TugasError } from './tugas.js';
import { COOKIE, login, logout, parseCookies, sessionUser, loginBlocked, loginFailed, loginSucceeded, admins } from './auth.js';

export const API_VERSION = 3; // 1–2 = Google Apps Script, 3 = self-hosted server
const YT_RE = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = msg => new HttpError(400, msg);

function cleanName(name, fallback) {
  const n = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  return n || fallback;
}

// Materi Admin: item rahasia punya id berawalan "p_". Tidak pernah ikut daftar publik, dan file-nya
// (/media/<jenis>/p_…) hanya bisa dibuka admin yang sedang masuk (dicek Caddy lewat /api/private-check).
export const PRIVATE_PREFIX = 'p_';
export const isPrivate = id => String(id || '').startsWith(PRIVATE_PREFIX);
export const PRIVATE_MEDIA_RE = /^\/[a-z]+\/p_/;

// A folder id from the client: null (root) or an existing folder in the same area (public / Materi Admin).
function targetFolder(folderId, priv = false) {
  if (folderId === null || folderId === undefined || folderId === '') return null;
  const f = items.get(String(folderId));
  if (!f || !f.is_folder || isPrivate(f.id) !== !!priv) throw bad('Folder tujuan tidak ditemukan');
  return f.id;
}

// Processing priority: images and documents first, videos (slow) last.
const PRIORITY = { image: 0, office: 1, video: 10 };

function mediaHeaders(res, file) {
  if (/\.(html?|xhtml|shtml|svgz?|xml|xsl|js|mjs)$/i.test(file)) {
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Security-Policy', 'sandbox');
  }
  if (file.endsWith('.m3u8')) res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  else if (file.endsWith('.ts')) res.setHeader('Content-Type', 'video/mp2t');
  if (!res.getHeader('Cache-Control')) {
    res.setHeader('Cache-Control', file.startsWith('files/') ? 'public, max-age=3600' : 'public, max-age=86400');
  }
}

async function serveBucketMedia(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.sendStatus(405);
  const [kind, name, ...rest] = req.mediaKey.split('/');
  const id = kind === 'thumbs' || kind === 'previews' ? path.posix.parse(name || '').name : name;
  if (!ID_RE.test(id || '')) return res.sendStatus(404);
  const item = items.get(id);
  if (!item || !item.file) return res.sendStatus(404);
  const key = req.mediaKey;
  const exact = { files: item.file, thumbs: item.thumb, previews: item.preview };
  const known = kind === 'hls' ? rest.length && item.hls && key.startsWith(`${path.posix.dirname(item.hls)}/`)
    : Object.hasOwn(exact, kind) && exact[kind] === key;
  if (!known) return res.sendStatus(404);

  const opts = { Range: req.headers.range, IfNoneMatch: req.headers['if-none-match'] };
  const head = req.method === 'HEAD';
  if (opts.Range && req.headers['if-range']) {
    const source = await readObject(key, {}, true);
    const ifRange = req.headers['if-range'];
    if (ifRange !== source.ETag && ifRange !== source.LastModified?.toUTCString()) delete opts.Range;
  }
  let object;
  try { object = await readObject(key, opts, head); }
  catch (error) {
    const status = error.$metadata?.httpStatusCode;
    if (status === 416) {
      const source = await readObject(key, {}, true);
      res.setHeader('Content-Range', `bytes */${source.ContentLength}`);
    }
    if ([304, 404, 416].includes(status)) return res.status(status).end();
    throw error;
  }
  res.type(path.posix.extname(key) || 'application/octet-stream');
  mediaHeaders(res, key);
  res.setHeader('Accept-Ranges', 'bytes');
  if (object.ETag) res.setHeader('ETag', object.ETag);
  if (object.LastModified) res.setHeader('Last-Modified', object.LastModified.toUTCString());
  if (object.ContentLength !== undefined) res.setHeader('Content-Length', object.ContentLength);
  if (object.ContentRange) res.setHeader('Content-Range', object.ContentRange);
  res.status(object.ContentRange ? 206 : 200);
  if (head) return res.end();
  await pipeline(object.Body, res);
}

// Register a file that is already on disk at `srcPath` as a new item.
export async function registerFile({ srcPath, name, mime, folderId, size, uploadId, source, id, createdAt }) {
  const prior = bucketEnabled && uploadId && items.byUpload(uploadId);
  if (prior) {
    await fsp.rm(srcPath, { force: true });
    return prior;
  }
  id = id || uid();
  const file = await placeFile(srcPath, id, name, mime);
  const kind = kindOf(path.posix.basename(file), mime); // stored name has an extension even when the original had none
  const record = {
    id, name, mime: mime || '', folder_id: folderId, size, file, created_at: createdAt || now(),
    status: kind ? 'processing' : 'ready', upload_id: uploadId, source,
  };
  let item;
  db.exec('BEGIN');
  try {
    item = items.insert(record);
    if (kind) enqueue(id, PRIORITY[kind]);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (bucketEnabled) {
      await deleteObject(file).catch(e => console.warn(`[${id}] ${e.message}`));
      const registered = uploadId && items.byUpload(uploadId);
      if (registered) return registered;
    }
    throw error;
  }
  if (bucketEnabled) await fsp.rm(srcPath, { force: true });
  return item;
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Caddy (Docker) + pintu depan lewat Tailscale (VPS manggalasatya60.com, Funnel): alamat pengunjung asli
  // diambil dari X-Forwarded-For yang disusun Caddy. Penting untuk batas percobaan login & cookie Secure.
  app.set('trust proxy', ['loopback', 'uniquelocal', '100.64.0.0/10', 'fd7a:115c:a1e0::/48']);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    next();
  });

  // ——— Resumable uploads (tus protocol) at /api/upload ———
  const tus = new TusServer({
    path: '/api/upload',
    relativeLocation: true,
    maxSize: config.maxUploadBytes,
    datastore: new FileStore({ directory: config.uploadDir }),
    async onIncomingRequest(req) {
      if (!sessionUser(req.headers.get('cookie'))) throw { status_code: 401, body: 'Silakan masuk sebagai admin untuk mengupload\n' };
    },
    async onUploadCreate(req, upload) {
      const md = upload.metadata || {};
      if (!cleanName(md.filename, '')) throw { status_code: 400, body: 'Nama file kosong\n' };
      try { targetFolder(md.folder_id, md.private === '1'); } catch (e) { throw { status_code: 400, body: e.message + '\n' }; }
      return { metadata: md };
    },
    async onUploadFinish(req, upload) {
      const md = upload.metadata || {};
      let folderId = null;
      const priv = md.private === '1';
      try { folderId = targetFolder(md.folder_id, priv); } catch { /* folder deleted during upload → root */ }
      const item = await registerFile({
        id: priv ? PRIVATE_PREFIX + uid() : undefined,
        srcPath: path.join(config.uploadDir, upload.id),
        name: cleanName(md.filename, 'file'),
        mime: String(md.filetype || '').slice(0, 100),
        folderId, size: upload.size ?? upload.offset, uploadId: upload.id,
      });
      await fsp.rm(path.join(config.uploadDir, upload.id + '.json'), { force: true });
      return { headers: { 'X-Item-Id': item.id } };
    },
  });
  app.all(['/api/upload', '/api/upload/*'], (req, res) => tus.handle(req, res));

  // ——— JSON API ———
  const json = express.json({ limit: '1mb' });

  app.get(['/api', '/api/items'], (req, res) => {
    const user = sessionUser(req.headers.cookie);
    if ((req.query.action || 'list') !== 'list') return res.status(400).json({ ok: false, error: 'Aksi tidak dikenal: ' + req.query.action });
    // Browser boleh menyimpan, tetapi wajib bertanya dulu: bila daftar tidak berubah, jawabannya 304 tanpa isi (Express memakai ETag)
    res.set({ 'Cache-Control': 'private, no-cache', Vary: 'Cookie' });
    // space=admin: hanya Materi Admin (khusus admin); selain itu hanya materi umum
    const admin = req.query.space === 'admin';
    if (admin && !user) return res.status(401).json({ ok: false, error: 'Silakan masuk sebagai admin' });
    if (!admin && req.query.summary === 'portal') {
      const publicIds = PRIVATE_PREFIX + '*';
      const roots = db.prepare('SELECT id, name, is_folder, folder_id FROM items WHERE is_folder = 1 AND folder_id IS NULL AND id NOT GLOB ?').all(publicIds);
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM items WHERE is_folder = 0 AND id NOT GLOB ?').get(publicIds);
      return res.json({ ok: true, admin: !!user, user: user || null, items: roots, fileCount: count });
    }
    res.json({ ok: true, version: API_VERSION, admin: !!user, user: user || null,
      items: items.all().filter(i => isPrivate(i.id) === admin).map(toApi) });
  });

  app.get('/api/health', async (req, res) => {
    const user = sessionUser(req.headers.cookie);
    const jobs = Object.fromEntries(db.prepare('SELECT state, COUNT(*) AS n FROM jobs GROUP BY state').all().map(r => [r.state, r.n]));
    const out = { ok: true, version: API_VERSION, queue: { queued: jobs.queued || 0, running: jobs.running || 0 } };
    if (user) {
      const disk = await diskFree();
      out.disk = disk;
      out.lowDisk = !!disk && disk.free < config.lowDiskBytes;
      out.failed = db.prepare("SELECT id, name, error FROM items WHERE status = 'failed'").all();
    }
    res.set('Cache-Control', 'no-store').json(out);
  });

  // Cross-site requests can't send JSON without a CORS preflight, which this server never allows.
  const sameOrigin = (req, res, next) => {
    if (!req.is('application/json')) return res.status(415).json({ ok: false, error: 'Kirim sebagai application/json' });
    const deny = () => res.status(403).json({ ok: false, error: 'Asal permintaan tidak diizinkan' });
    // Browsers say whether a request comes from the site's own page. Prefer that over comparing
    // Origin with Host, because tunnels/proxies in front of Caddy (e.g. Tailscale Funnel) may rewrite Host.
    const site = req.headers['sec-fetch-site'];
    if (site) {
      if (site !== 'same-origin' && site !== 'none') return deny();
    } else {
      const origin = req.headers.origin;
      if (origin && origin !== 'null') {
        let host = '';
        try { host = new URL(origin).host; } catch { /* invalid */ }
        if (host !== req.headers.host) return deny();
      }
    }
    next();
  };

  app.post(['/api', '/api/items'], sameOrigin, json, async (req, res) => {
    const b = req.body || {};
    try {
      const out = await handleAction(req, res, b);
      res.json({ ok: true, ...out });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res.status(e.status || 500).json({ ok: false, error: e instanceof HttpError ? e.message : 'Terjadi kesalahan di server' });
    }
  });

  // ——— Kuis buatan AI ———
  // Semua orang membaca soal yang tersimpan; hanya admin yang meminta Claude membuat soal (berbayar).
  // Video lewat pintu depan (luar kampus): daftar kualitas dibatasi (lihat hls-cap.js)
  app.get('/api/hls-cap', async (req, res) => {
    const p = String(req.query.p || '');
    const m = p.match(/^\/hls\/([A-Za-z0-9_-]+)\/(?:[A-Za-z0-9_-]+\/)?master\.m3u8$/);
    if (!m) return res.status(404).end();
    if (isPrivate(m[1]) && !sessionUser(req.headers.cookie)) return res.status(403).end();
    try {
      const key = p.slice(1);
      if (bucketEnabled && items.get(m[1])?.hls !== key) return res.status(404).end();
      const text = bucketEnabled ? await (await readObject(key)).Body.transformToString()
        : await fsp.readFile(path.join(config.mediaDir, key), 'utf8');
      res.set({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': isPrivate(m[1]) ? 'private, no-store' : 'public, max-age=300' }).send(capMaster(text));
    } catch { res.status(404).end(); }
  });

  // Caddy menanyakan ini sebelum menyajikan file Materi Admin
  app.get('/api/private-check', (req, res) => {
    res.set('Cache-Control', 'no-store').status(sessionUser(req.headers.cookie) ? 204 : 403).end();
  });

  app.get('/api/quiz', (req, res) => {
    if (isPrivate(req.query.folder) && !sessionUser(req.headers.cookie)) return res.status(401).json({ ok: false, error: 'Silakan masuk sebagai admin' });
    const files = items.subtree(String(req.query.folder || '')).filter(i => !i.is_folder);
    const byId = new Map(files.map(f => [f.id, f]));
    res.set('Cache-Control', 'no-store').json({
      ok: true, ai: aiEnabled(),
      files: quizStore.many([...byId.keys()]).map(r => ({ id: r.item_id, name: byId.get(r.item_id).name, questions: r.questions, essays: r.essays, subject: r.subject, subjectOk: r.subject_ok })),
    });
  });
  const generating = new Set();
  app.post('/api/quiz', sameOrigin, express.json({ limit: '6mb' }), async (req, res) => {
    const fail = (status, error) => res.status(status).json({ ok: false, error });
    try {
      if (!sessionUser(req.headers.cookie)) return fail(401, 'Silakan masuk sebagai admin');
      if (!aiEnabled()) return fail(400, 'Soal AI belum aktif: isi ANTHROPIC_API_KEY di server/.env lalu jalankan ulang server');
      const b = req.body || {};
      const item = items.get(String(b.id || ''));
      if (!item || item.is_folder) return fail(400, 'File tidak ditemukan');
      const pages = Array.isArray(b.pages) ? b.pages.slice(0, 200).map(p => String(p ?? '')) : null;
      if (!pages || !pages.length) return fail(400, 'Teks materi kosong');
      if (pages.reduce((n, p) => n + p.length, 0) > MAX_CHARS) return fail(413, 'Materi terlalu panjang untuk dibuatkan soal sekaligus');
      if (b.kind === 'essay') return await makeEssays(item, pages, res);
      const have = quizStore.get(item.id);
      // more: tambah soal baru ke bank; force: buat ulang dari nol; selain itu: pakai yang sudah ada
      if (have && !b.force && !b.more) return res.json({ ok: true, count: have.questions.length, added: 0, cached: true });
      const old = have && !b.force ? have.questions : [];
      if (old.length >= MAX_PER_FILE) return res.json({ ok: true, count: old.length, added: 0, full: true });
      if (generating.has(item.id)) return fail(409, 'Soal untuk file ini sedang dibuat');
      generating.add(item.id);
      try {
        const avoid = old.map(q => q.question);
        // mapel = folder paling atas tempat file disimpan; daftar mapel = semua folder paling atas
        const chain = [];
        for (let f = item; f; f = f.folder_id ? items.get(f.folder_id) : null) chain.unshift(f.name);
        const ctx = { name: item.name, pages, avoid, mapel: chain.length > 1 ? chain[0] : '', path: chain.join(' › '),
          mapels: items.all().filter(i => i.is_folder && !i.folder_id).map(i => i.name) };
        let out = await generateQuestions(ctx);
        let merged = mergeQuestions(old, out.questions);
        // Claude hanya mengulang soal lama → coba sekali lagi dengan peringatan
        if (old.length && !merged.added && out.questions.length) {
          out = await generateQuestions({ ...ctx, retry: true });
          merged = mergeQuestions(old, out.questions);
        }
        const { all, added } = merged;
        quizStore.put(item.id, quizModel(), all, out.chars, out.subject, out.subjectOk);
        res.json({ ok: true, count: all.length, added, subject: out.subject, subjectOk: out.subjectOk, skipped: out.skipped || null, reason: added ? null : noNewReason(out, out.questions.length > 0) });
      } finally { generating.delete(item.id); }
    } catch (e) {
      if (!(e instanceof QuizAiError)) console.error(e);
      fail(502, e instanceof QuizAiError ? e.message : 'Gagal membuat soal: ' + e.message);
    }
  });

  // Soal essay: setiap permintaan menambah ± 8 soal baru ke bank essay file itu
  async function makeEssays(item, pages, res) {
    const old = quizStore.essays(item.id);
    if (old.length >= MAX_ESSAYS_PER_FILE) return res.json({ ok: true, count: old.length, added: 0, full: true });
    const key = 'essay:' + item.id;
    if (generating.has(key)) return res.status(409).json({ ok: false, error: 'Soal essay untuk file ini sedang dibuat' });
    generating.add(key);
    try {
      const chain = [];
      for (let f = item; f; f = f.folder_id ? items.get(f.folder_id) : null) chain.unshift(f.name);
      const out = await generateEssays({ name: item.name, pages, avoid: old.map(q => q.question), mapel: chain.length > 1 ? chain[0] : '', path: chain.join(' › ') });
      const { all, added } = mergeEssays(old, out.essays);
      if (added) quizStore.putEssays(item.id, quizModel(), all, out.chars);
      res.json({ ok: true, count: all.length, added, reason: added ? null : (out.skipped || (out.returned ? 'Claude hanya mengulang soal essay yang sudah ada' : 'Claude tidak menemukan bahan soal essay baru di materi ini')) });
    } finally { generating.delete(key); }
  }

  app.post('/api/quiz/remove', sameOrigin, json, (req, res) => {
    if (!sessionUser(req.headers.cookie)) return res.status(401).json({ ok: false, error: 'Silakan masuk sebagai admin' });
    const remove = req.body?.kind === 'essay' ? quizStore.removeEssay : quizStore.removeQuestion;
    const ok = remove(String(req.body?.id || ''), String(req.body?.question || ''));
    res.status(ok ? 200 : 404).json(ok ? { ok: true } : { ok: false, error: 'Soal tidak ditemukan' });
  });

  async function handleAction(req, res, b) {
    const action = String(b.action || '');
    // Public actions
    if (action === 'login') {
      const ip = req.ip;
      if (loginBlocked(ip)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
      const s = login(b.username, b.password);
      if (!s) { loginFailed(ip); throw new HttpError(401, 'Nama atau kata sandi salah'); }
      loginSucceeded(ip);
      res.cookie(COOKIE, s.token, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' }); // cookie sesi: hilang saat browser ditutup; server juga membatasi umurnya
      return { user: s.username };
    }
    if (action === 'logout') {
      logout(parseCookies(req.headers.cookie)[COOKIE]);
      res.clearCookie(COOKIE, { path: '/' });
      return {};
    }
    if (action === 'me') {
      const user = sessionUser(req.headers.cookie);
      return { admin: !!user, user: user || null };
    }

    if (action === 'track') { // statistik pengunjung (dashboard admin); kunjungan admin tidak dihitung
      if (!sessionUser(req.headers.cookie)) {
        track({ kind: String(b.kind || ''), item: b.item, visitor: b.visitor, device: b.device, host: req.headers.host, ip: req.ip });
      }
      return {};
    }

    // Pesan bantuan dari taruna (kode perangkat menunjukkan percakapan miliknya)
    if (action === 'helpSend' || action === 'helpThread') {
      try {
        return action === 'helpSend'
          ? { thread: userSend({ visitor: b.visitor, name: b.name, body: b.body, context: b.context, ip: req.ip }) }
          : { thread: userThread({ visitor: b.visitor, markRead: !!b.read }) };
      } catch (e) { if (e instanceof HelpError) throw bad(e.message); throw e; }
    }

    // Sub-web Tugas: semua orang membaca daftar tugas dan menandai "sudah saya kerjakan"; hanya admin yang mencatat tugas
    if (action.startsWith('tugas')) {
      const admin = sessionUser(req.headers.cookie);
      try {
        if (action === 'tugasList') return listTugas({ visitor: b.visitor, mark: !!b.mark, admin: !!admin, ip: req.ip });
        if (action === 'tugasDone') return setDone({ visitor: b.visitor, id: b.id, done: !!b.done, ip: req.ip, admin: !!admin });
        if (!admin) throw new HttpError(401, 'Silakan masuk sebagai admin');
        if (action === 'tugasSave') return { id: saveTugas(admin, b) };
        if (action === 'tugasDelete') { deleteTugas(b.id); return {}; }
        if (action === 'tugasRemind') return { count: remindTugas(admin, b.ids, b.note) };
        if (action === 'tugasClose') { closeTugas(admin, b.id, !!b.closed); return {}; }
        if (action === 'tugasPublish') { setPublished(admin, !!b.on); return {}; } // terbitkan / tutup sub-web Tugas untuk taruna
      } catch (e) { if (e instanceof TugasError) throw bad(e.message); throw e; }
      throw bad('Aksi tidak dikenal: ' + action);
    }

    // Everything else is admin only
    if (action.startsWith('helpAdmin')) {
      const admin = sessionUser(req.headers.cookie);
      if (!admin) throw new HttpError(401, 'Silakan masuk sebagai admin');
      try {
        if (action === 'helpAdminInbox') return inbox();
        if (action === 'helpAdminThread') return { thread: adminThread(b.id) };
        if (action === 'helpAdminReply') return { thread: adminReply(b.id, admin, b.body) };
        if (action === 'helpAdminStatus') return { thread: adminSetStatus(b.id, !!b.closed) };
      } catch (e) { if (e instanceof HelpError) throw bad(e.message); throw e; }
      throw bad('Aksi tidak dikenal: ' + action);
    }
    if (action === 'stats') {
      if (!sessionUser(req.headers.cookie)) throw new HttpError(401, 'Silakan masuk sebagai admin');
      return { stats: { ...stats(), disk: await diskFree() } };
    }
    const known = ['createFolder', 'addLink', 'move', 'rename', 'delete', 'uploadedItem', 'retry'];
    if (!known.includes(action)) throw bad('Aksi tidak dikenal: ' + action);
    if (!sessionUser(req.headers.cookie)) throw new HttpError(401, 'Silakan masuk sebagai admin');

    switch (action) {
      case 'createFolder': {
        const name = cleanName(b.name, '');
        if (!name) throw bad('Nama folder kosong');
        const priv = !!b.private;
        const item = items.insert({ id: (priv ? PRIVATE_PREFIX : '') + uid(), name, is_folder: true, folder_id: targetFolder(b.folder_id, priv) });
        return { item: toApi(item) };
      }
      case 'addLink': {
        const m = String(b.url || '').match(YT_RE);
        if (!m) throw bad('Link YouTube tidak valid');
        const priv = !!b.private;
        const item = items.insert({ id: (priv ? PRIVATE_PREFIX : '') + uid(), name: cleanName(b.name, 'Video YouTube'), folder_id: targetFolder(b.folder_id, priv), mime: 'video/youtube', url: m[0] });
        return { item: toApi(item) };
      }
      case 'move': {
        const item = items.get(String(b.id));
        if (!item) throw bad('Item tidak ditemukan');
        const target = targetFolder(b.folder_id, isPrivate(item.id)); // Materi Admin tidak bisa dipindah ke materi umum (dan sebaliknya)
        if (target && (target === item.id || items.isDescendant(target, item.id))) throw bad('Tidak bisa memindahkan folder ke dalam subfolder-nya sendiri');
        items.move(item.id, target);
        quizStore.resetSubject(items.subtree(item.id).map(i => i.id));
        return {};
      }
      case 'rename': {
        const item = items.get(String(b.id));
        if (!item) throw bad('Item tidak ditemukan');
        const name = cleanName(b.name, '');
        if (!name) throw bad('Nama kosong');
        items.rename(item.id, name);
        return { item: toApi(items.get(item.id)) };
      }
      case 'delete': {
        const all = items.subtree(String(b.id));
        if (!all.length) return { deleted: [] };
        for (const it of all) {
          if (!it.is_folder) { await trashItem(it.id, it.file); quizStore.delete(it.id); }
          items.delete(it.id);
        }
        return { deleted: all.map(i => i.id) };
      }
      case 'uploadedItem': { // the item a finished tus upload became
        const id = String(b.upload_id || '').split('/').pop();
        const item = items.byUpload(id);
        if (!item) throw bad('Upload belum selesai');
        return { item: toApi(item) };
      }
      case 'retry': { // re-run processing for a failed item
        const item = items.get(String(b.id));
        if (!item || item.is_folder || !item.file) throw bad('Item tidak ditemukan');
        const kind = itemKind(item);
        if (!kind) throw bad('File ini tidak perlu diproses');
        items.update(item.id, { status: 'processing', progress: 0, error: null });
        enqueue(item.id, PRIORITY[kind]);
        return { item: toApi(items.get(item.id)) };
      }
    }
  }

  // ——— Static files (Caddy serves these in production; this is for running without it) ———
  if (config.serveStatic) {
    app.get('/config.js', (req, res) => {
      const independent = process.env.AKPOL_INDEPENDENT === '1' ? 'window.AKPOL_INDEPENDENT = true;\n' : '';
      res.type('application/javascript').set({ 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' }).send('window.AKPOL_SERVER = true;\n' + independent);
    });
    app.use('/media', (req, res, next) => {
      let decoded;
      try { decoded = decodeURIComponent(req.path); } catch { return res.status(400).end(); }
      if (!decoded.startsWith('/') || decoded.slice(1).split('/').some(part => !part || part.startsWith('.') || /[\x00-\x1f\x7f\\]/.test(part))) {
        return res.status(404).end();
      }
      if (PRIVATE_MEDIA_RE.test(decoded)) {
        if (!sessionUser(req.headers.cookie)) return res.status(403).end();
        res.setHeader('Cache-Control', 'private, no-store');
      }
      if (req.query.dl === '1') res.setHeader('Content-Disposition', 'attachment');
      req.mediaKey = decoded.slice(1);
      next();
    }, bucketEnabled ? (req, res, next) => serveBucketMedia(req, res).catch(next) : express.static(config.mediaDir, {
      fallthrough: false, index: false, dotfiles: 'deny',
      setHeaders(res, p) {
        mediaHeaders(res, path.relative(config.mediaDir, p).split(path.sep).join('/'));
      },
    }));
    app.use('/vendor', express.static(path.join(config.siteDir, 'vendor'), {
      fallthrough: false, maxAge: '7d',
      setHeaders(res, p) { if (p.endsWith('.mjs')) res.setHeader('Content-Type', 'text/javascript'); },
    }));
    // Tema, lambang dan font tampilan (folder assets/ di repo)
    app.use('/assets', express.static(path.join(config.siteDir, 'assets'), { fallthrough: false, maxAge: '1d' }));
    app.get(['/', '/index.html'], (req, res) => {
      res.set('Cache-Control', 'no-cache').sendFile(path.join(config.siteDir, 'index.html'));
    });
  }

  app.use((req, res) => res.status(404).json({ ok: false, error: 'Tidak ditemukan' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 404 ? 'Tidak ditemukan' : 'Terjadi kesalahan di server' });
  });
  return app;
}

// Run directly: `node src/app.js`
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // First start: create the admin from ADMIN_USER / ADMIN_PASSWORD if there is none yet.
  if (admins.count() === 0 && process.env.ADMIN_USER && process.env.ADMIN_PASSWORD) {
    admins.set(process.env.ADMIN_USER, process.env.ADMIN_PASSWORD);
    console.log(`Admin "${process.env.ADMIN_USER}" dibuat.`);
  }
  if (admins.count() === 0) console.warn('Belum ada admin. Buat dengan: node src/cli.js add-admin <nama>');
  if (config.serveStatic && !fs.existsSync(path.join(config.siteDir, 'index.html'))) console.warn('index.html tidak ditemukan di SITE_DIR=' + config.siteDir);
  createApp().listen(config.port, config.host, () => console.log(`Materi AKPOL server di http://${config.host}:${config.port}`));
}

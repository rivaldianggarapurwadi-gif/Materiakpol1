// Pesan bantuan di dalam web: taruna menulis ke Tim IT, admin membalas dari panel Bantuan.
// Satu percakapan per perangkat (kode acak perangkat yang sama dengan statistik, disimpan sebagai hash).
import crypto from 'node:crypto';
import { db, now } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS help_threads (
  id           TEXT PRIMARY KEY,
  visitor      TEXT NOT NULL UNIQUE,       -- hash kode acak perangkat
  name         TEXT NOT NULL DEFAULT '',   -- nama yang diisi taruna (boleh kosong)
  status       TEXT NOT NULL DEFAULT 'open', -- open | closed
  unread_admin INTEGER NOT NULL DEFAULT 0,
  unread_user  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS help_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  TEXT NOT NULL REFERENCES help_threads(id) ON DELETE CASCADE,
  sender     TEXT NOT NULL,                -- user | admin
  admin      TEXT,                         -- nama admin yang membalas
  body       TEXT NOT NULL,
  context    TEXT,                         -- halaman / folder / file saat pesan dikirim
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS help_messages_thread ON help_messages(thread_id, id);
`);

export class HelpError extends Error {}
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;
const hashVisitor = v => crypto.createHash('sha256').update('akpol-help:' + v).digest('base64url').slice(0, 22);
const clean = (t, max) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
export const MAX_BODY = 2000;

// paling banyak 8 pesan per 10 menit per perangkat dan per alamat
const recent = new Map();
function limited(key, t) {
  const list = (recent.get(key) || []).filter(x => t - x < 10 * 60e3);
  if (list.length >= 8) return true;
  list.push(t);
  recent.set(key, list);
  if (recent.size > 20000) recent.clear();
  return false;
}

const msgOut = m => ({ id: m.id, from: m.sender, admin: m.admin || null, body: m.body, context: m.context ? JSON.parse(m.context) : null, at: m.created_at });
const threadByVisitor = v => db.prepare('SELECT * FROM help_threads WHERE visitor = ?').get(hashVisitor(v));
const messagesOf = id => db.prepare('SELECT * FROM help_messages WHERE thread_id = ? ORDER BY id').all(id).map(msgOut);

function checkVisitor(v) { if (!VISITOR_RE.test(String(v || ''))) throw new HelpError('Kode perangkat tidak valid — muat ulang halaman'); }

// ——— Taruna ———
export function userSend({ visitor, name, body, context, ip }, t = Date.now()) {
  checkVisitor(visitor);
  const text = clean(body, MAX_BODY);
  if (text.length < 2) throw new HelpError('Pesan masih kosong');
  if (limited('v:' + visitor, t) || limited('ip:' + ip, t)) throw new HelpError('Terlalu banyak pesan. Tunggu beberapa menit, ya.');
  const ctx = context && typeof context === 'object'
    ? JSON.stringify(Object.fromEntries(['page', 'folder', 'file', 'quiz', 'link'].filter(k => context[k]).map(k => [k, clean(context[k], 300)])))
    : null;
  let th = threadByVisitor(visitor);
  const ts = now();
  if (!th) {
    const id = crypto.randomBytes(9).toString('base64url');
    db.prepare('INSERT INTO help_threads (id, visitor, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, hashVisitor(visitor), clean(name, 60), ts, ts);
    th = threadByVisitor(visitor);
  }
  db.prepare("UPDATE help_threads SET status = 'open', unread_admin = unread_admin + 1, updated_at = ?, name = CASE WHEN ? <> '' THEN ? ELSE name END WHERE id = ?")
    .run(ts, clean(name, 60), clean(name, 60), th.id);
  db.prepare('INSERT INTO help_messages (thread_id, sender, body, context, created_at) VALUES (?, ?, ?, ?, ?)').run(th.id, 'user', text, ctx, ts);
  return userThread({ visitor });
}

// Percakapan milik perangkat ini; markRead: balasan admin dianggap sudah dibaca
export function userThread({ visitor, markRead = false }) {
  checkVisitor(visitor);
  const th = threadByVisitor(visitor);
  if (!th) return { messages: [], unread: 0, status: null };
  if (markRead && th.unread_user) db.prepare('UPDATE help_threads SET unread_user = 0 WHERE id = ?').run(th.id);
  return { messages: messagesOf(th.id), unread: markRead ? 0 : th.unread_user, status: th.status, name: th.name };
}

// ——— Admin ———
export function inbox() {
  const threads = db.prepare(`SELECT t.*, (SELECT body FROM help_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last,
      (SELECT sender FROM help_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_from,
      (SELECT COUNT(*) FROM help_messages m WHERE m.thread_id = t.id) AS count
    FROM help_threads t ORDER BY (t.status = 'open') DESC, t.updated_at DESC LIMIT 200`).all();
  return {
    unread: threads.reduce((n, t) => n + (t.unread_admin ? 1 : 0), 0),
    threads: threads.map(t => ({ id: t.id, name: t.name, status: t.status, unread: t.unread_admin, last: t.last, lastFrom: t.last_from, count: t.count, updated: t.updated_at })),
  };
}
export function adminThread(id) {
  const th = db.prepare('SELECT * FROM help_threads WHERE id = ?').get(String(id || ''));
  if (!th) throw new HelpError('Percakapan tidak ditemukan');
  if (th.unread_admin) db.prepare('UPDATE help_threads SET unread_admin = 0 WHERE id = ?').run(th.id);
  return { id: th.id, name: th.name, status: th.status, messages: messagesOf(th.id) };
}
export function adminReply(id, admin, body) {
  const th = db.prepare('SELECT * FROM help_threads WHERE id = ?').get(String(id || ''));
  if (!th) throw new HelpError('Percakapan tidak ditemukan');
  const text = clean(body, MAX_BODY);
  if (text.length < 1) throw new HelpError('Balasan masih kosong');
  const ts = now();
  db.prepare('INSERT INTO help_messages (thread_id, sender, admin, body, created_at) VALUES (?, ?, ?, ?, ?)').run(th.id, 'admin', admin, text, ts);
  db.prepare('UPDATE help_threads SET unread_user = unread_user + 1, unread_admin = 0, updated_at = ? WHERE id = ?').run(ts, th.id);
  return adminThread(th.id);
}
export function adminSetStatus(id, closed) {
  const r = db.prepare('UPDATE help_threads SET status = ? WHERE id = ?').run(closed ? 'closed' : 'open', String(id || ''));
  if (!r.changes) throw new HelpError('Percakapan tidak ditemukan');
  return adminThread(id);
}

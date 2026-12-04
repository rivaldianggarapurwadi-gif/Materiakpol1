// Sub-web "Tugas": daftar tugas kuliah per mapel yang dicatat Tim Akademik (admin), supaya taruna yang
// ketinggalan atau lupa tetap tahu apa yang harus dikerjakan dan kapan tenggatnya.
// Setiap tugas punya catatan: kapan diumumkan, kapan diingatkan lagi, berapa perangkat yang sudah membuka
// daftar tugas, dan berapa yang menandai "sudah saya kerjakan" — bukti bahwa Tim Akademik sudah mengingatkan.
import crypto from 'node:crypto';
import { db, now } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS tugas (
  id         TEXT PRIMARY KEY,
  mapel      TEXT NOT NULL,
  title      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',   -- instruksi lengkap
  kelas      TEXT NOT NULL DEFAULT '',   -- untuk siapa: "Semua kelas", "Kelas 3A"
  session    TEXT NOT NULL DEFAULT '',   -- "Pertemuan 5"
  given      TEXT NOT NULL,              -- tanggal kuliah saat tugas diberikan (YYYY-MM-DD)
  due        TEXT,                       -- tenggat (YYYY-MM-DD); NULL = belum ditentukan
  due_time   TEXT,                       -- HH:MM WIB; NULL = sampai akhir hari
  submit     TEXT NOT NULL DEFAULT '',   -- cara / tempat pengumpulan
  link       TEXT NOT NULL DEFAULT '',   -- lampiran (alamat web)
  dosen      TEXT NOT NULL DEFAULT '',
  closed     INTEGER NOT NULL DEFAULT 0, -- ditutup admin (sudah dikumpulkan / dibatalkan)
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tugas_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  tugas_id TEXT NOT NULL,
  kind     TEXT NOT NULL,                -- dicatat | diumumkan | diubah | diingatkan | ditutup | dibuka
  admin    TEXT NOT NULL,
  note     TEXT NOT NULL DEFAULT '',
  at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tugas_log_tugas ON tugas_log(tugas_id, id);
CREATE TABLE IF NOT EXISTS tugas_seen (tugas_id TEXT NOT NULL, visitor TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (tugas_id, visitor));
CREATE TABLE IF NOT EXISTS tugas_done (tugas_id TEXT NOT NULL, visitor TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (tugas_id, visitor));
CREATE TABLE IF NOT EXISTS tugas_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

export class TugasError extends Error {}
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hashVisitor = v => crypto.createHash('sha256').update('akpol-tugas:' + v).digest('base64url').slice(0, 22);
const clean = (t, max) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const line = (t, max) => clean(t, max).replace(/\s+/g, ' ');
const WIB = 7 * 3600e3;
export const todayWib = (t = Date.now()) => new Date(t + WIB).toISOString().slice(0, 10);

// satu alamat tidak bisa menggelembungkan hitungan "dibuka" / "dikerjakan": 120 catatan per menit
const rate = new Map();
function limited(ip, t = Date.now()) {
  const r = rate.get(ip);
  if (!r || t - r.t > 60e3) { rate.set(ip, { n: 1, t }); if (rate.size > 20000) rate.clear(); return false; }
  return ++r.n > 120;
}

function fields(b) {
  const mapel = line(b.mapel, 60), title = line(b.title, 200);
  if (!mapel) throw new TugasError('Pilih mapelnya');
  if (title.length < 3) throw new TugasError('Judul tugas masih kosong');
  const given = String(b.given || '') || todayWib();
  if (!DATE_RE.test(given)) throw new TugasError('Tanggal diberikan tidak valid');
  const due = b.due ? String(b.due) : null;
  if (due && !DATE_RE.test(due)) throw new TugasError('Tanggal tenggat tidak valid');
  const dueTime = due && b.dueTime ? String(b.dueTime) : null;
  if (dueTime && !TIME_RE.test(dueTime)) throw new TugasError('Jam tenggat tidak valid');
  if (due && due < given) throw new TugasError('Tenggat tidak boleh sebelum tanggal tugas diberikan');
  const link = line(b.link, 500);
  if (link && !/^https?:\/\/\S+$/i.test(link)) throw new TugasError('Link lampiran harus diawali http:// atau https://');
  return { mapel, title, detail: clean(b.detail, 5000), kelas: line(b.kelas, 60), session: line(b.session, 60), given, due, due_time: dueTime,
    submit: line(b.submit, 300), link, dosen: line(b.dosen, 120) };
}
// Sub-web Tugas baru terlihat taruna setelah admin menerbitkannya. Bawaan: tertutup (hanya admin yang bisa membuka).
export function publishState() {
  const r = db.prepare("SELECT value FROM tugas_meta WHERE key = 'published'").get();
  try { return r ? JSON.parse(r.value) : { on: false }; } catch { return { on: false }; }
}
export function setPublished(admin, on) {
  on = !!on;
  if (publishState().on === on) return;
  db.prepare("INSERT INTO tugas_meta (key, value) VALUES ('published', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ on, by: admin, at: now() }));
  // tugas yang dicatat selama sub-web tertutup baru "diumumkan" saat diterbitkan
  if (on) for (const t of db.prepare("SELECT id FROM tugas WHERE closed = 0 AND id NOT IN (SELECT tugas_id FROM tugas_log WHERE kind = 'diumumkan')").all()) log(t.id, 'diumumkan', admin);
}
const log = (id, kind, admin, note = '') => db.prepare('INSERT INTO tugas_log (tugas_id, kind, admin, note, at) VALUES (?, ?, ?, ?, ?)').run(id, kind, admin, line(note, 300), now());
const get = id => db.prepare('SELECT * FROM tugas WHERE id = ?').get(String(id || ''));
function need(id) { const t = get(id); if (!t) throw new TugasError('Tugas tidak ditemukan'); return t; }

// ——— Semua orang ———
// mark: halaman Tugas dibuka oleh perangkat ini → dihitung sebagai "sudah melihat" semua tugas yang masih aktif
export function listTugas({ visitor, mark = false, admin = false, ip = '' } = {}) {
  const pub = publishState();
  if (!pub.on && !admin) return { published: false, today: todayWib(), tugas: [], done: [] }; // belum diterbitkan: taruna tidak mendapat apa pun
  const rows = db.prepare('SELECT * FROM tugas ORDER BY created_at DESC LIMIT 500').all();
  const v = VISITOR_RE.test(String(visitor || '')) ? hashVisitor(visitor) : null;
  if (v && mark && !admin && !limited(ip)) {
    const ins = db.prepare('INSERT OR IGNORE INTO tugas_seen (tugas_id, visitor, at) VALUES (?, ?, ?)');
    const ts = now();
    for (const t of rows) if (!t.closed) ins.run(t.id, v, ts);
  }
  const count = table => new Map(db.prepare(`SELECT tugas_id, COUNT(*) AS n FROM ${table} GROUP BY tugas_id`).all().map(r => [r.tugas_id, r.n]));
  const seen = count('tugas_seen'), done = count('tugas_done');
  const logs = new Map();
  for (const l of db.prepare('SELECT tugas_id, kind, admin, note, at FROM tugas_log ORDER BY id').all()) {
    if (!logs.has(l.tugas_id)) logs.set(l.tugas_id, []);
    logs.get(l.tugas_id).push({ kind: l.kind, admin: l.admin, note: l.note, at: l.at });
  }
  return {
    published: pub.on, publishedAt: pub.at || null, publishedBy: pub.by || null,
    today: todayWib(),
    tugas: rows.map(t => {
      const lg = logs.get(t.id) || [];
      const rem = lg.filter(l => l.kind === 'diingatkan');
      return { id: t.id, mapel: t.mapel, title: t.title, detail: t.detail, kelas: t.kelas, session: t.session, given: t.given, due: t.due, dueTime: t.due_time,
        submit: t.submit, link: t.link, dosen: t.dosen, closed: !!t.closed, by: t.created_by, created: t.created_at, updated: t.updated_at,
        announced: (lg.find(l => l.kind === 'diumumkan') || {}).at || null,
        seen: seen.get(t.id) || 0, done: done.get(t.id) || 0, reminders: rem.length, lastReminder: rem.length ? rem[rem.length - 1].at : null, log: lg.slice(-30) };
    }),
    done: v ? db.prepare('SELECT tugas_id FROM tugas_done WHERE visitor = ?').all(v).map(r => r.tugas_id) : [],
  };
}

// "Sudah saya kerjakan" per perangkat (tanpa nama)
export function setDone({ visitor, id, done, ip = '', admin = false }) {
  if (!admin && !publishState().on) throw new TugasError('Sub-web Tugas belum dibuka');
  if (!VISITOR_RE.test(String(visitor || ''))) throw new TugasError('Kode perangkat tidak valid — muat ulang halaman');
  if (limited(ip)) throw new TugasError('Terlalu banyak permintaan. Coba lagi sebentar.');
  const t = need(id), v = hashVisitor(visitor);
  if (done) db.prepare('INSERT OR IGNORE INTO tugas_done (tugas_id, visitor, at) VALUES (?, ?, ?)').run(t.id, v, now());
  else db.prepare('DELETE FROM tugas_done WHERE tugas_id = ? AND visitor = ?').run(t.id, v);
  return { id: t.id, done: !!done, count: db.prepare('SELECT COUNT(*) AS n FROM tugas_done WHERE tugas_id = ?').get(t.id).n };
}

// ——— Admin (Tim Akademik) ———
export function saveTugas(admin, b) {
  const f = fields(b), ts = now();
  if (b.id) {
    const t = need(b.id);
    db.prepare(`UPDATE tugas SET mapel = ?, title = ?, detail = ?, kelas = ?, session = ?, given = ?, due = ?, due_time = ?, submit = ?, link = ?, dosen = ?, updated_at = ? WHERE id = ?`)
      .run(f.mapel, f.title, f.detail, f.kelas, f.session, f.given, f.due, f.due_time, f.submit, f.link, f.dosen, ts, t.id);
    const changed = t.due !== f.due || (t.due_time || null) !== f.due_time ? 'tenggat diubah' : '';
    log(t.id, 'diubah', admin, changed);
    return t.id;
  }
  const id = crypto.randomBytes(8).toString('base64url');
  db.prepare(`INSERT INTO tugas (id, mapel, title, detail, kelas, session, given, due, due_time, submit, link, dosen, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, f.mapel, f.title, f.detail, f.kelas, f.session, f.given, f.due, f.due_time, f.submit, f.link, f.dosen, admin, ts, ts);
  log(id, publishState().on ? 'diumumkan' : 'dicatat', admin); // selama sub-web tertutup, tugas baru dicatat saja
  return id;
}
export function deleteTugas(id) {
  const t = need(id);
  for (const table of ['tugas_log', 'tugas_seen', 'tugas_done']) db.prepare(`DELETE FROM ${table} WHERE tugas_id = ?`).run(t.id);
  db.prepare('DELETE FROM tugas WHERE id = ?').run(t.id);
}
// Admin mencatat bahwa tugas diingatkan lagi (mis. setelah menyalin teks pengingat ke grup WhatsApp)
export function remindTugas(admin, ids, note = '') {
  if (!publishState().on) throw new TugasError('Terbitkan dulu sub-web Tugas sebelum mengingatkan taruna');
  const list = (Array.isArray(ids) ? ids : [ids]).slice(0, 100).map(get).filter(Boolean);
  if (!list.length) throw new TugasError('Tugas tidak ditemukan');
  for (const t of list) log(t.id, 'diingatkan', admin, note);
  return list.length;
}
export function closeTugas(admin, id, closed) {
  const t = need(id);
  if (!!t.closed === !!closed) return;
  db.prepare('UPDATE tugas SET closed = ?, updated_at = ? WHERE id = ?').run(closed ? 1 : 0, now(), t.id);
  log(t.id, closed ? 'ditutup' : 'dibuka', admin);
}

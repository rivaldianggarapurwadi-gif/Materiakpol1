// Statistik pengunjung untuk dashboard admin.
// Yang dicatat hanya: kapan, jenis kejadian (halaman dibuka / materi dibuka / video diputar), materi mana,
// kode acak perangkat (di-hash, bukan nama atau IP), lewat kampus atau internet, dan jenis perangkat.
// Kunjungan admin yang sedang masuk tidak dihitung.
import crypto from 'node:crypto';
import { db, items } from './db.js';
import { kindOf } from './storage.js';

db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  ts      INTEGER NOT NULL,          -- waktu (ms)
  day     TEXT NOT NULL,             -- tanggal WIB, YYYY-MM-DD
  hour    INTEGER NOT NULL,          -- jam WIB 0..23
  kind    TEXT NOT NULL,             -- page | open | play
  item_id TEXT,
  visitor TEXT NOT NULL,             -- hash kode acak perangkat
  via     TEXT NOT NULL,             -- kampus | internet
  device  TEXT NOT NULL              -- hp | tablet | laptop
);
CREATE INDEX IF NOT EXISTS events_day ON events(day);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
`);

const WIB = 7 * 3600e3;
export const dayOf = ts => new Date(ts + WIB).toISOString().slice(0, 10);
const hourOf = ts => new Date(ts + WIB).getUTCHours();
const KINDS = new Set(['page', 'open', 'play']);
const DEVICES = new Set(['hp', 'tablet', 'laptop']);
const VISITOR_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DEDUPE_MS = { page: 30 * 60e3, open: 10 * 60e3, play: 10 * 60e3 }; // muat ulang halaman tidak dihitung dua kali
const ONLINE_MS = 5 * 60e3;

const online = new Map(); // visitor → { t, via }
const recent = new Map(); // visitor|kind|item → waktu terakhir dicatat
const rate = new Map();   // ip → { n, t }

// Dibuka lewat alamat jaringan kampus (10.x, kampus.*) atau lewat internet (manggalasatya60.com)
export function viaOf(host) {
  const h = String(host || '').replace(/:\d+$/, '').toLowerCase();
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|localhost$|kampus\.)/.test(h) ? 'kampus' : 'internet';
}

const insert = db.prepare('INSERT INTO events (ts, day, hour, kind, item_id, visitor, via, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');

export function track({ kind, item, visitor, device, host, ip }, t = Date.now()) {
  if (!VISITOR_RE.test(String(visitor || ''))) return false;
  // paling banyak 60 catatan per menit per alamat
  const r = rate.get(ip);
  if (!r || t - r.t > 60e3) rate.set(ip, { n: 1, t });
  else if (++r.n > 60) return false;
  if (rate.size > 20000) rate.clear();

  const v = crypto.createHash('sha256').update('akpol:' + visitor).digest('base64url').slice(0, 16);
  const via = viaOf(host);
  online.set(v, { t, via });
  if (online.size > 20000) for (const [k, o] of online) if (t - o.t > ONLINE_MS) online.delete(k);
  if (kind === 'ping') return true;
  if (!KINDS.has(kind)) return false;

  let itemId = null;
  if (kind !== 'page') {
    const it = items.get(String(item || ''));
    if (!it || it.is_folder) return false;
    itemId = it.id;
  }
  const key = `${v}|${kind}|${itemId || ''}`;
  if (t - (recent.get(key) || 0) < DEDUPE_MS[kind]) return true;
  recent.set(key, t);
  if (recent.size > 50000) for (const [k, at] of recent) if (t - at > 30 * 60e3) recent.delete(k);

  insert.run(t, dayOf(t), hourOf(t), kind, itemId, v, via, DEVICES.has(device) ? device : 'laptop');
  if (Math.random() < 0.002) db.prepare('DELETE FROM events WHERE ts < ?').run(t - 400 * 86400e3); // simpan ±13 bulan
  return true;
}

// Ringkasan untuk dashboard: 30 hari terakhir (WIB), plus yang sedang membuka web sekarang.
export function stats(t = Date.now()) {
  const days = [...Array(30)].map((_, i) => dayOf(t - (29 - i) * 86400e3));
  const from = days[0], today = days[29], from7 = days[23];
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const uniq = (fromDay) => one('SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE day >= ?', fromDay).n;

  const byDay = new Map(db.prepare(`SELECT day, COUNT(DISTINCT visitor) AS visitors, SUM(kind = 'page') AS views,
      SUM(kind = 'open') AS opens, SUM(kind = 'play') AS plays FROM events WHERE day >= ? GROUP BY day`).all(from).map(r => [r.day, r]));
  const daily = days.map(day => ({ day, visitors: byDay.get(day)?.visitors || 0, views: byDay.get(day)?.views || 0, opens: byDay.get(day)?.opens || 0, plays: byDay.get(day)?.plays || 0 }));

  const hours = Array(24).fill(0);
  for (const r of db.prepare("SELECT hour, COUNT(*) AS n FROM events WHERE day >= ? GROUP BY hour").all(from)) hours[r.hour] = r.n;

  // nama & mapel tiap materi (mapel = folder paling atas)
  const all = new Map(items.all().map(i => [i.id, i]));
  const rootOf = it => { let f = it, seen = 0; while (f && f.folder_id && all.get(f.folder_id) && seen++ < 50) f = all.get(f.folder_id); return f && f !== it ? f.name : 'Tanpa folder'; };
  const isVideo = it => it.mime === 'video/youtube' || kindOf(it.name, it.mime) === 'video';

  const top = db.prepare(`SELECT item_id, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u FROM events
      WHERE day >= ? AND kind IN ('open', 'play') AND item_id IS NOT NULL GROUP BY item_id ORDER BY n DESC`).all(from);
  const mapel = new Map();
  const files = [];
  for (const r of top) {
    const it = all.get(r.item_id);
    if (!it) continue; // sudah dihapus
    const m = rootOf(it);
    mapel.set(m, (mapel.get(m) || 0) + r.n);
    if (files.length < 10) files.push({ id: it.id, name: it.name, mapel: m, video: isVideo(it), n: r.n, u: r.u });
  }

  const split = col => Object.fromEntries(db.prepare(`SELECT ${col} AS k, COUNT(DISTINCT visitor) AS n FROM events WHERE day >= ? GROUP BY ${col}`).all(from).map(r => [r.k, r.n]));
  const sums = one(`SELECT SUM(kind = 'page') AS views, SUM(kind = 'open') AS opens, SUM(kind = 'play') AS plays FROM events WHERE day >= ?`, from);

  const live = [...online.values()].filter(o => t - o.t < ONLINE_MS);
  const list = [...all.values()];
  const fileItems = list.filter(i => !i.is_folder);
  return {
    generated: t,
    online: { total: live.length, kampus: live.filter(o => o.via === 'kampus').length, internet: live.filter(o => o.via === 'internet').length },
    visitors: { today: uniq(today), d7: uniq(from7), d30: uniq(from) },
    totals30: { views: sums.views || 0, opens: sums.opens || 0, plays: sums.plays || 0 },
    daily, hours,
    topFiles: files,
    mapel: [...mapel].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 12),
    via: split('via'),
    device: split('device'),
    content: {
      folders: list.length - fileItems.length,
      files: fileItems.length,
      videos: fileItems.filter(isVideo).length,
      size: fileItems.reduce((a, i) => a + (i.size || 0), 0),
      processing: fileItems.filter(i => i.status === 'processing').length,
      failed: fileItems.filter(i => i.status === 'failed').length,
    },
    since: one('SELECT MIN(ts) AS t FROM events').t,
  };
}

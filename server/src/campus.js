// Deteksi "pengunjung sedang di WiFi kampus AKPOL".
// Pengunjung manggalasatya60.com datang lewat VPS, jadi app melihat alamat internet (publik) mereka.
// Server ini sendiri juga tersambung ke WiFi kampus, sehingga keluar ke internet lewat alamat publik
// kampus yang sama (NAT). Alamat pengunjung = alamat publik server (atau satu blok /24) → di WiFi kampus.
// Tambahan manual lewat .env: CAMPUS_PUBLIC_IPS=103.1.2.3,103.1.2.0/24 (dipisah koma).

const IP_SOURCES = ['https://api.ipify.org', 'https://icanhazip.com', 'https://ifconfig.me/ip'];
const REFRESH_MS = 10 * 60 * 1000;

let ownIp = '';
let checkedAt = 0;
let pending = null;

const v4 = ip => {
  const m = String(ip || '').trim().replace(/^::ffff:/, '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every(n => n <= 255) ? parts : null;
};
const toInt = p => ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];

function inRange(ip, rule) {
  const p = v4(ip);
  if (!p) return false;
  const [base, bitsRaw] = String(rule).trim().split('/');
  const b = v4(base);
  if (!b) return false;
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!(bits >= 0 && bits <= 32)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((toInt(p) & mask) >>> 0) === ((toInt(b) & mask) >>> 0);
}

const isPrivate = ip => ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8'].some(r => inRange(ip, r));

export function manualRules(env = process.env) {
  return String(env.CAMPUS_PUBLIC_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
}

async function lookupOwnIp(fetchImpl = fetch) {
  for (const url of IP_SOURCES) {
    try {
      const r = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) continue;
      const ip = (await r.text()).trim();
      if (v4(ip) && !isPrivate(ip)) return ip;
    } catch {}
  }
  return '';
}

export async function serverPublicIp({ fetchImpl, force } = {}) {
  if (process.env.CAMPUS_AUTO_IP === '0') return '';
  if (!force && checkedAt && Date.now() - checkedAt < REFRESH_MS) return ownIp;
  if (!pending) {
    pending = lookupOwnIp(fetchImpl).then(ip => {
      if (ip) ownIp = ip; // gagal sementara → pakai alamat terakhir yang diketahui
      checkedAt = Date.now();
      return ownIp;
    }).finally(() => { pending = null; });
  }
  return pending;
}

// Benar bila alamat pengunjung berasal dari jaringan kampus.
export async function isCampusVisitor(ip, opts = {}) {
  if (!v4(ip)) return false;
  if (isPrivate(ip)) return true; // langsung dari LAN/WiFi kampus (10.x)
  if (manualRules(opts.env).some(rule => inRange(ip, rule))) return true;
  const own = await serverPublicIp(opts);
  return !!own && inRange(ip, own + '/24');
}

export const _test = { inRange, reset() { ownIp = ''; checkedAt = 0; pending = null; } };

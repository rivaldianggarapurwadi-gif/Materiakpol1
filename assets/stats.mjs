// Dashboard statistik (khusus admin, ?page=stats). Data dari aksi API "stats" (server/src/stats.js).
// Grafik dibuat dengan HTML biasa: batang tipis, satu warna per seri, angka tetap memakai warna teks,
// tooltip saat diarahkan/ketuk, dan tabel di bawah grafik harian untuk yang butuh angka persis.

const DAY_FMT = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const DOW_FMT = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const num = n => Number(n || 0).toLocaleString('id-ID');
const pct = (n, t) => t ? Math.round(n / t * 100) + '%' : '0%';
const dayDate = d => new Date(d + 'T00:00:00Z');

// Angka sumbu yang bulat: 0, setengah, puncak
function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].map(s => s * p).find(s => s * 2 >= v / 2 && Math.ceil(v / s) <= 4) || p * 10;
  return Math.ceil(v / step) * step;
}

function tile(label, value, sub = '', live = false) {
  return `<div class="st-tile${live ? ' live' : ''}"><span class="st-tile-label">${live ? '<i class="st-dot" aria-hidden="true"></i>' : ''}${label}</span><b class="st-tile-value">${value}</b>${sub ? `<span class="st-tile-sub">${sub}</span>` : ''}</div>`;
}

// Grafik batang vertikal satu seri. bars: [{ v, label, tip }]
function columns(bars, { ticks = [], ariaLabel }) {
  const max = niceMax(Math.max(0, ...bars.map(b => b.v)));
  const grid = [max, max / 2, 0].map(g => `<div class="st-grid" style="bottom:${g / max * 100}%"><span>${num(g)}</span></div>`).join('');
  const cols = bars.map((b, i) => `<div class="st-col" tabindex="0" data-tip="${b.tip}" aria-label="${b.tip.replace(/<[^>]+>/g, ' ')}">
      <i style="height:${b.v ? Math.max(b.v / max * 100, 1.5) : 0}%"></i></div>`).join('');
  const xs = bars.map((b, i) => `<span>${ticks.includes(i) ? b.label : ''}</span>`).join('');
  return `<div class="st-cols-wrap" role="img" aria-label="${ariaLabel}">
      <div class="st-plot">${grid}<div class="st-cols" style="--n:${bars.length}">${cols}</div></div>
      <div class="st-x" style="--n:${bars.length}">${xs}</div></div>`;
}

// Daftar dengan batang horizontal. rows: [{ name, sub, v, extra }]
function hbars(rows, unit, esc) {
  if (!rows.length) return '<p class="st-empty">Belum ada data.</p>';
  const max = Math.max(...rows.map(r => r.v)) || 1;
  return `<ol class="st-hbars">${rows.map(r => `<li>
      <div class="st-hb-text"><span class="st-hb-name">${esc(r.name)}</span>${r.sub ? `<span class="st-hb-sub">${esc(r.sub)}</span>` : ''}</div>
      <div class="st-hb-track"><i style="width:${Math.max(r.v / max * 100, 2)}%"></i></div>
      <span class="st-hb-val">${num(r.v)}<small> ${unit}</small></span></li>`).join('')}</ol>`;
}

// Batang tersusun (bagian dari keseluruhan) + legenda berlabel. parts: [{ key, label, v }]
function split(parts) {
  const total = parts.reduce((a, p) => a + p.v, 0);
  if (!total) return '<p class="st-empty">Belum ada data.</p>';
  const seg = parts.filter(p => p.v).map(p => `<i class="st-c${p.slot}" style="flex:${p.v}" data-tip="<b>${p.label}</b> · ${num(p.v)} orang (${pct(p.v, total)})" tabindex="0" aria-label="${p.label} ${num(p.v)} orang"></i>`).join('');
  const legend = parts.map(p => `<li><i class="st-sw st-c${p.slot}" aria-hidden="true"></i><span>${p.label}</span><b>${num(p.v)}</b><small>${pct(p.v, total)}</small></li>`).join('');
  return `<div class="st-split">${seg}</div><ul class="st-legend">${legend}</ul>`;
}

export function renderStatsDashboard(el, s, { esc, fmtSize }) {
  const daily = s.daily || [];
  const empty = !s.since;
  const updated = new Date(s.generated).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const lastIdx = daily.length - 1;

  const dayBars = daily.map(d => ({
    v: d.visitors,
    label: DAY_FMT.format(dayDate(d.day)),
    tip: `<b>${DOW_FMT.format(dayDate(d.day))}</b><br>${num(d.visitors)} pengunjung<br>${num(d.views)} kali web dibuka<br>${num(d.opens)} materi · ${num(d.plays)} video`,
  }));
  const hourBars = (s.hours || []).map((v, h) => ({ v, label: String(h).padStart(2, '0'), tip: `<b>Pukul ${String(h).padStart(2, '0')}.00–${String(h).padStart(2, '0')}.59 WIB</b><br>${num(v)} aktivitas` }));
  const busiest = (s.hours || []).reduce((b, v, h) => (v > b.v ? { v, h } : b), { v: 0, h: -1 });

  const c = s.content || {};
  const disk = s.disk;
  el.innerHTML = `
  <div class="st-bar">
    <span>Diperbarui ${updated} · otomatis tiap menit</span>
    <button type="button" class="btn small" onclick="loadStatsPage()">Perbarui</button>
  </div>
  ${empty ? `<div class="st-note">📊 Statistik mulai dihitung sejak fitur ini dipasang. Angka akan terisi begitu taruna membuka web.</div>` : ''}
  <section class="st-tiles" aria-label="Ringkasan">
    ${tile('Sedang membuka web', num(s.online?.total), `${num(s.online?.kampus)} kampus · ${num(s.online?.internet)} internet`, true)}
    ${tile('Pengunjung hari ini', num(s.visitors?.today))}
    ${tile('Pengunjung 7 hari', num(s.visitors?.d7))}
    ${tile('Pengunjung 30 hari', num(s.visitors?.d30))}
    ${tile('Materi dibuka', num(s.totals30?.opens), '30 hari terakhir')}
    ${tile('Video diputar', num(s.totals30?.plays), '30 hari terakhir')}
  </section>

  <section class="st-card">
    <div class="st-head"><h2>Pengunjung per hari</h2><span>30 hari terakhir · satu perangkat dihitung sekali per hari</span></div>
    ${columns(dayBars, { ticks: [0, 7, 14, 21, lastIdx], ariaLabel: 'Grafik jumlah pengunjung per hari selama 30 hari terakhir' })}
    <details class="st-table"><summary>Lihat sebagai tabel</summary>
      <div class="st-table-scroll"><table><thead><tr><th>Tanggal</th><th>Pengunjung</th><th>Web dibuka</th><th>Materi</th><th>Video</th></tr></thead>
      <tbody>${daily.slice().reverse().map(d => `<tr><td>${DOW_FMT.format(dayDate(d.day))}</td><td>${num(d.visitors)}</td><td>${num(d.views)}</td><td>${num(d.opens)}</td><td>${num(d.plays)}</td></tr>`).join('')}</tbody></table></div>
    </details>
  </section>

  <div class="st-grid2">
    <section class="st-card">
      <div class="st-head"><h2>Paling banyak dibuka</h2><span>30 hari terakhir</span></div>
      ${hbars((s.topFiles || []).map(f => ({ name: f.name, sub: (f.video ? '🎬 ' : '📄 ') + f.mapel + ' · ' + num(f.u) + ' orang', v: f.n })), 'kali', esc)}
    </section>
    <section class="st-card">
      <div class="st-head"><h2>Per mapel</h2><span>materi + video dibuka, 30 hari</span></div>
      ${hbars((s.mapel || []).map(m => ({ name: m.name, v: m.n })), 'kali', esc)}
    </section>
  </div>

  <div class="st-grid2">
    <section class="st-card">
      <div class="st-head"><h2>Dari mana</h2><span>pengunjung 30 hari</span></div>
      ${split([{ slot: 1, label: 'WiFi kampus', v: s.via?.kampus || 0 }, { slot: 3, label: 'Internet (manggalasatya60.com)', v: s.via?.internet || 0 }])}
      <div class="st-head st-head-2"><h2>Perangkat</h2></div>
      ${split([{ slot: 1, label: 'HP', v: s.device?.hp || 0 }, { slot: 2, label: 'Tablet', v: s.device?.tablet || 0 }, { slot: 3, label: 'Laptop / PC', v: s.device?.laptop || 0 }])}
    </section>
    <section class="st-card">
      <div class="st-head"><h2>Jam paling ramai</h2><span>${busiest.h >= 0 ? `puncak pukul ${String(busiest.h).padStart(2, '0')}.00 WIB` : '30 hari terakhir'}</span></div>
      ${columns(hourBars, { ticks: [0, 6, 12, 18, 23], ariaLabel: 'Grafik aktivitas per jam (WIB) selama 30 hari terakhir' })}
    </section>
  </div>

  <section class="st-card">
    <div class="st-head"><h2>Isi server</h2></div>
    <div class="st-facts">
      <div><b>${num(c.files)}</b><span>file</span></div>
      <div><b>${num(c.videos)}</b><span>video</span></div>
      <div><b>${num(c.folders)}</b><span>folder</span></div>
      <div><b>${fmtSize(c.size || 0)}</b><span>total ukuran</span></div>
      ${disk ? `<div><b>${fmtSize(disk.free)}</b><span>sisa disk dari ${fmtSize(disk.total)}</span></div>` : ''}
      <div><b>${num(c.processing)}</b><span>sedang diproses</span></div>
      <div class="${c.failed ? 'bad' : ''}"><b>${num(c.failed)}</b><span>gagal diproses</span></div>
    </div>
  </section>
  <p class="st-foot">Yang dicatat hanya waktu, materi yang dibuka, kampus/internet, dan jenis perangkat — tanpa nama, akun, atau alamat IP. Kunjungan admin yang sedang masuk tidak dihitung.${s.since ? ` Data sejak ${new Date(s.since).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}.` : ''}</p>
  <div class="st-tip" role="tooltip" hidden></div>`;

  // Tooltip: satu elemen, mengikuti batang yang diarahkan / disentuh / difokus
  const tip = el.querySelector('.st-tip');
  const show = t => {
    tip.innerHTML = t.dataset.tip; tip.hidden = false;
    const r = t.getBoundingClientRect(), box = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    let x = r.left + r.width / 2 - box.left - w / 2;
    x = Math.max(0, Math.min(x, box.width - w));
    tip.style.left = x + 'px';
    tip.style.top = (r.top - box.top - tip.offsetHeight - 8) + 'px';
    el.querySelectorAll('.is-hot').forEach(n => n.classList.remove('is-hot'));
    t.classList.add('is-hot');
  };
  const hide = () => { tip.hidden = true; el.querySelectorAll('.is-hot').forEach(n => n.classList.remove('is-hot')); };
  el.querySelectorAll('[data-tip]').forEach(t => {
    t.addEventListener('mouseenter', () => show(t));
    t.addEventListener('focus', () => show(t));
    t.addEventListener('click', () => show(t));
    t.addEventListener('mouseleave', hide);
    t.addEventListener('blur', hide);
  });
}

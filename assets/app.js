// Dua mode backend:
//  - SERVER: server sendiri (folder server/, lihat server/PANDUAN.md). /config.js dari server mengisi AKPOL_SERVER = true.
//  - Google Drive lewat Apps Script (GitHub Pages, lihat SETUP.md).
// Fitur kuis (tombol Kuis, Kuis Tentir dan "Latihan" di pembaca PDF). false = disembunyikan; bank soal tetap tersimpan.
const QUIZ_ENABLED = true;

const SERVER = window.AKPOL_SERVER === true;

// ——— Server Bahan Pelajaran: alamat internet (Tailscale Funnel) & alamat jaringan kampus ———
const PUBLIC_URL = typeof window.AKPOL_PUBLIC_URL === 'string' ? window.AKPOL_PUBLIC_URL : '';
const CAMPUS_URL = typeof window.AKPOL_CAMPUS_URL === 'string' ? window.AKPOL_CAMPUS_URL : 'http://10.4.128.65/';
const withPath = base => base.replace(/\/?$/, '/') + location.search.replace(/([?&])drive=1(&|$)/, '$1').replace(/[?&]$/, '') + location.hash;
// Sudah di alamat kampus (IP jaringan AKPOL / kampus.* / localhost)? Maka tombol & banner tidak perlu.
const ON_CAMPUS = (() => {
  const h = location.hostname;
  try { if (h === new URL(CAMPUS_URL).hostname) return true; } catch (e) {}
  return h === 'localhost' || /^kampus\./.test(h) || /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(h);
})();
// Tombol "WiFi kampus" di header: selalu ada (kecuali sudah di alamat kampus), membawa halaman yang sedang dibuka
(function campusButton() {
  const btn = document.getElementById('campusBtn');
  if (!btn || ON_CAMPUS || !CAMPUS_URL) return;
  const go = () => { btn.href = withPath(CAMPUS_URL); };
  go();
  window.addEventListener('hashchange', go);
  window.addEventListener('popstate', go);
  btn.addEventListener('pointerdown', go); // alamat folder berubah lewat History API
  btn.addEventListener('focus', go);
  btn.hidden = false;
})();
// Di WiFi kampus? Pindah otomatis ke alamat kampus (lebih cepat, video lancar). Di luar kampus: tetap di sini.
// Server mengenali WiFi kampus dari alamat internet pengunjung (sama dengan alamat internet kampus).
const CAMPUS_TRY_KEY = 'akpol_campus_try';
function autoCampus() {
  if (!SERVER || ON_CAMPUS || !CAMPUS_URL) return;
  const q = new URLSearchParams(location.search);
  let st = {};
  try {
    if (q.get('internet') === '1') localStorage.setItem('akpol_campus_auto', 'off'); // pilihan pengguna: tetap versi internet
    if (q.get('internet') === '0') localStorage.removeItem('akpol_campus_auto');
    if (localStorage.getItem('akpol_campus_auto') === 'off') return;
    st = JSON.parse(localStorage.getItem(CAMPUS_TRY_KEY) || '{}');
  } catch (e) {}
  const t = Date.now();
  // Baru saja dipindah tapi kembali ke sini (alamat kampus tidak terbuka) → jangan coba lagi selama 6 jam
  if (st.fail && t - st.fail < 6 * 3600e3) return;
  if (st.at && t - st.at < 60e3) {
    try { localStorage.setItem(CAMPUS_TRY_KEY, JSON.stringify({ fail: t })); } catch (e) {}
    return;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  fetch('api/campus', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal })
    .then(r => r.ok ? r.json() : {})
    .then(d => {
      if (!d || d.campus !== true) return;
      try { localStorage.setItem(CAMPUS_TRY_KEY, JSON.stringify({ at: Date.now() })); } catch (e) {}
      location.replace(withPath(CAMPUS_URL));
    })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}
(function routeToServer() {
  if (SERVER) { autoCampus(); return; }
  // GitHub Pages / Railway: pindah ke server Bahan Pelajaran, tetapi hanya bila server benar-benar menjawab
  if (!PUBLIC_URL || new URLSearchParams(location.search).get('drive') === '1') return;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  fetch(PUBLIC_URL.replace(/\/?$/, '/') + 'config.js?ping=' + Date.now(), { cache: 'no-store', signal: ctl.signal })
    .then(r => r.ok ? r.text() : '')
    .then(t => { if (/AKPOL_SERVER\s*=\s*true/.test(t)) location.replace(withPath(PUBLIC_URL)); })
    .catch(() => {}) // server mati → tetap di versi Google Drive
    .finally(() => clearTimeout(timer));
})();
// URL Web App dari Google Apps Script (lihat SETUP.md). Ganti dengan URL milikmu.
const API_URL = SERVER ? 'api' : DRIVE_API_URL;
const CHUNK = 24 * 1024 * 1024; // 24 MB per potongan lewat Apps Script (kelipatan 256 KB, < batas 50 MB setelah base64)

let currentPath = [];
let allItems = [];
let imgZoom = 1;
let viewerCurrentId = null;
let viewerReturnFocus = null;
let viewerPreviousOverflow = '';
const pageName = new URLSearchParams(location.search).get('page');
// Sub-web (hanya di server sendiri): "/" = portal, ?page=materi = Bahan Pelajaran, ?page=tugas = Tugas.
// Link lama tetap jalan: ?f=<folder> dan #v=<video> langsung membuka Bahan Pelajaran.
const urlHasFolder = !!new URLSearchParams(location.search).get('f');
let currentView = pageName === 'courses' ? 'videos' : pageName === 'upload' ? 'upload' : pageName === 'admin' && SERVER ? 'admin' : pageName === 'stats' && SERVER ? 'stats'
  : pageName === 'tugas' && SERVER ? 'tugas'
  : SERVER && !pageName && !urlHasFolder && !/^#v=/.test(location.hash) ? 'portal' : 'files';
const SUBWEB = currentView === 'portal' ? 'portal' : currentView === 'tugas' ? 'tugas' : 'bahan';
const SITE_URL = 'https://manggalasatya60.com/'; // alamat yang dibagikan ke taruna (bukan alamat IP kampus)
// Materi Admin (?page=admin): ruang file khusus admin, terpisah dari materi umum; file-nya hanya bisa dibuka dari halaman ini
const ADMIN_SPACE = currentView === 'admin';
const isManageView = () => currentView === 'upload' || currentView === 'admin';
const ROOT_NAME = ADMIN_SPACE ? 'Materi Admin' : 'Semua Materi';
let loaded = false; // daftar materi sudah pernah berhasil dimuat

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
function currentFolderId() { return currentPath.length ? currentPath[currentPath.length-1].id : null; }
function fmtDate(ts) { return new Date(ts).toLocaleDateString('id-ID', { day:'2-digit', month:'short', year:'numeric' }); }
function fmtSize(b) {
  if (!b) return '—';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b/1024).toFixed(1) + ' KB';
  if (b < 1073741824) return (b/1048576).toFixed(1) + ' MB';
  return (b/1073741824).toFixed(1) + ' GB';
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function getExt(n) { return (n.split('.').pop()||'').toLowerCase(); }
// Ekstensi sebuah item: dari namanya; bila namanya tanpa ekstensi (file dari Google Drive), dari file yang disimpan
// server (server memberi ekstensi sesuai isi file) atau dari jenis (mime) file.
const MIME_EXT = { 'application/pdf': 'pdf', 'application/msword': 'doc', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'text/plain': 'txt', 'image/jpeg': 'jpg', 'image/png': 'png', 'audio/mpeg': 'mp3' };
function itemExt(item) {
  const name = String(item.name || '');
  if (/\.[A-Za-z0-9]{1,5}$/.test(name)) return getExt(name);
  const stored = decodeURIComponent(String(item.src || '').split('?')[0].split('/').pop() || '');
  if (/\.[A-Za-z0-9]{1,5}$/.test(stored)) return getExt(stored);
  return MIME_EXT[String(item.mime || '').split(';')[0].trim().toLowerCase()] || '';
}
const natCmp = new Intl.Collator('id', { numeric: true, sensitivity: 'base' }).compare; // "2 Rambu" sebelum "10 Laka"
const DAY = 86400000;
function isNew(item) { return !!item.created_at && Date.now() - new Date(item.created_at).getTime() < 3 * DAY; }
function fmtAgo(ts) {
  const d = Math.floor((new Date().setHours(0,0,0,0) - new Date(ts).setHours(0,0,0,0)) / DAY);
  if (!(d >= 0)) return fmtDate(ts);
  return d === 0 ? 'Hari ini' : d === 1 ? 'Kemarin' : d < 7 ? d + ' hari lalu' : fmtDate(ts);
}

// ——— Kentung: maskot stiker (assets/kentung/<pose>.webp), ukuran asli [lebar, tinggi] ———
const K = { angry: [414, 454], cool: [382, 479], cry: [426, 440], drink: [424, 456], eat: [408, 467], fight: [470, 555], game: [394, 492], guitar: [458, 488], heart: [420, 476], hello: [468, 1000], laptop: [394, 500], laugh: [442, 534], love: [455, 465], please: [403, 456], point: [382, 527], pray: [400, 460], pushup: [465, 414], relax: [479, 496], run: [422, 510], salute: [458, 560], sleep: [534, 426], smug: [398, 528], study: [480, 488], think: [454, 458], thumbs: [478, 530], tired: [436, 460], yawn: [419, 446] };
// size = lebar tampil (px); tinggi mengikuti perbandingan gambar.
// Tiap pose punya dua file: <pose>.webp dan <pose>-s.webp (setengah ukuran, ±15 KB).
// Stiker kecil (kartu mapel, baris, toast) selalu memakai file kecil; yang besar dipilih browser sesuai layar.
function kentung(pose, size, cls = '', alt = '') {
  if (!K[pose]) pose = 'thumbs';
  const [w, h] = K[pose], src = 'assets/kentung/' + pose;
  const files = size <= 100 ? `src="${src}-s.webp"` : `src="${src}.webp" srcset="${src}-s.webp ${Math.round(w / 2)}w, ${src}.webp ${w}w" sizes="${size}px"`;
  return `<img class="k-sticker ${cls}" ${files} alt="${esc(alt)}" width="${w}" height="${h}" style="--k:${size}px" loading="lazy" decoding="async" draggable="false">`;
}
// Kartu keadaan (kosong / memuat / gagal). title & text sudah berupa HTML aman.
function stateCard(pose, title, text = '', actions = '', cls = '') {
  return `<div class="empty state-card ${cls}">${kentung(pose, 132, 'k-pop')}<h3>${title}</h3>${text ? `<p>${text}</p>` : ''}${actions ? `<div class="state-actions">${actions}</div>` : ''}</div>`;
}
// Pose Kentung untuk tiap mapel: yang cocok dengan namanya, sisanya tetap (tidak berubah-ubah) per nama
const MAPEL_POSE = [
  [/\blantas\b|lalu\s*lintas|lalin/i, 'point'], [/\btik\b|komputer|informatika|teknologi|siber/i, 'laptop'],
  [/sabhara|samapta|dalmas/i, 'salute'], [/reserse|reskrim|serse|penyidik/i, 'think'], [/\bintel/i, 'cool'],
  [/binmas|polmas|masyarakat/i, 'heart'], [/administrasi|\badm\b/i, 'study'], [/manajemen|pembinaan/i, 'smug'],
  [/ielts|inggris|english|toefl|bahasa/i, 'laugh'], [/jasmani|olahraga|binsik|fisik|bela\s*diri/i, 'pushup'],
  [/musik|seni|budaya/i, 'guitar'], [/polair|perairan/i, 'thumbs'], [/\bkb\b/i, 'fight'],
];
const POSE_POOL = ['thumbs', 'fight', 'run', 'pray', 'love'];
function poseFor(name) {
  for (const [re, pose] of MAPEL_POSE) if (re.test(name)) return pose;
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return POSE_POOL[h % POSE_POOL.length];
}

// Logo mapel (assets/mapel/<nama>.webp + <nama>-s.webp). Mapel tanpa logo memakai pose Kentung.
const MAPEL_BADGE = [
  [/manajemen|bin\s*polri|pembinaan/i, 'manajemen-bin-polri'], [/administrasi|\badm\b/i, 'administrasi-kepolisian'],
  [/binmas|polmas|bimbingan\s*masyarakat/i, 'binmas'], [/ielts|inggris|english|toefl/i, 'ielts'],
  [/\bintel/i, 'intel'], [/\bkb\b|karakter|kebhayangkaraan|karbhay/i, 'karakter-kebhayangkaraan'],
  [/lantas|lalu\s*lintas|lalin/i, 'lantas'], [/polair|perairan/i, 'polair'],
  [/reserse|reskrim|serse|penyidik/i, 'reserse'], [/sabhara|samapta|dalmas/i, 'sabhara'],
  [/\btik\b|teknologi\s*informasi|informatika/i, 'tik'],
];
// Penanggung jawab (PJ) materi tiap mapel: [nama, nomor WhatsApp (format 62…) atau '' bila belum ada]
const MAPEL_PJ = {
  'reserse': [['Anggara Mayora', '6285334815788'], ['Michael Revando', '6281392314047']],
  'administrasi-kepolisian': [['Airlangga Gellegar', '628815736511'], ['Syahrizal Hayya', '6285225098021']],
  'sabhara': [['Rafif Adib', '62895400806932'], ['Malik Madani', '6282179486798']],
  'ielts': [['Rifaldi', '6282117108415']],
  'lantas': [['Faiz Bramantyo', '6281779077973'], ['Gibran', '6282375381935']],
  'tik': [['Faiz Sudarsa', '6285271077928'], ['Arvito Tristan', '6282257039160']],
  'binmas': [['Chania Pasya', '6285274441766'], ['Benhard Christo', '6282160333362'], ['Radana Rasya', '628113023180']],
  'polair': [['Fathi Rizky', '6281266894988'], ['Athaar Ramdias', '6282148824439'], ['Klose Simanjuntak', '6285283122264']],
  'manajemen-bin-polri': [['Balqis Angelita', '6282138442919'], ['Steven Alexander', '6281224141367']],
  'karakter-kebhayangkaraan': [['Fajar Nugroho', '6289528407853'], ['Raihan Satmoko', '6282322756717']],
  'intel': [['Faris Dani', '6285233726622'], ['Naufal Aulia', '6282187552000']],
};
function mapelPJ(name) { return (MAPEL_PJ[mapelBadge(name)] || []).map(([n, wa]) => ({ name: n, wa })); }
// 6281266894988 → 0812-6689-4988
function fmtPhone(wa) { const d = '0' + wa.slice(2); return d.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3'); }
function waLink(wa, who, mapel) {
  const text = `Halo ${who}, saya mau tanya soal materi ${mapel} di Bahan Pelajaran.`;
  return `https://wa.me/${wa}?text=${encodeURIComponent(text)}`;
}
const WA_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.66 15l-1.3 4.76 4.88-1.28A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.18-1.14l-.3-.18-2.9.76.78-2.83-.2-.31A8.2 8.2 0 1 1 12 20.2zm4.5-6.14c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.55.12-.16.25-.63.8-.78.96-.14.16-.29.18-.53.06-.25-.12-1.04-.38-1.98-1.22-.73-.65-1.23-1.46-1.37-1.7-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.16.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47a.9.9 0 0 0-.65.31c-.23.25-.86.84-.86 2.05s.88 2.38 1 2.54c.12.16 1.73 2.64 4.2 3.7.59.26 1.05.41 1.4.52.59.19 1.13.16 1.55.1.47-.07 1.46-.6 1.66-1.17.2-.58.2-1.07.14-1.17-.06-.1-.22-.16-.47-.29z"/></svg>';
// ——— Minta bantuan: pesan ke Tim IT MS 60 langsung di web (server) · WhatsApp (mode Google Drive) ———
const HELP_CONTACTS = [['Rifaldi', '6282117108415'], ['Arvito Tristan', '6282257039160']];
// Info halaman yang ikut terkirim, supaya Tim IT tahu masalahnya di mana
function helpContext() {
  const vt = document.getElementById('viewerOverlay')?.classList.contains('open') ? document.getElementById('viewerTitle').textContent.trim() : '';
  const wt = document.getElementById('watch')?.classList.contains('open') && typeof W !== 'undefined' && W.item ? vTitle(W.item) : '';
  const qz = !document.getElementById('quizOverlay')?.hidden ? document.getElementById('quizTitle').textContent.trim() : '';
  return {
    page: { files: 'Materi', videos: 'Kursus', upload: 'Upload', admin: 'Materi Admin', stats: 'Statistik', portal: 'Beranda portal', tugas: 'Tugas' }[currentView] || 'Materi',
    folder: currentPath.length ? currentPath.map(p => p.name).join(' › ') : '',
    file: vt || wt, quiz: qz,
    link: location.href.replace(/[?&]drive=1/, ''),
  };
}
const ctxLabel = c => !c ? '' : [c.page, c.folder, c.file, c.quiz && 'Kuis ' + c.quiz].filter(Boolean).join(' › ');
function helpMessage(who) {
  const c = helpContext();
  return [`Halo ${who}, saya butuh bantuan di web Bahan Pelajaran.`, '', `Halaman: ${ctxLabel(c)}`, `Link: ${c.link}`, '', 'Masalah saya: '].join('\n');
}
function renderHelpContacts() { // mode Google Drive (tanpa server): kontak WhatsApp
  document.getElementById('helpSub').textContent = 'Chat Tim IT MS 60 lewat WhatsApp';
  document.getElementById('helpBody').innerHTML = `<p class="help-text">Materi tidak bisa dibuka, video macet, atau bingung cara pakainya? Pilih salah satu kontak:</p>
    <div class="help-contacts">${HELP_CONTACTS.map(([name, wa]) =>
    `<a class="help-contact" href="https://wa.me/${wa}?text=${encodeURIComponent(helpMessage(name))}" target="_blank" rel="noopener">
      <span class="help-avatar" aria-hidden="true">${esc(name.split(' ').map(w => w[0]).join('').slice(0, 2))}</span>
      <span class="help-who"><b>${esc(name)}</b><small>Tim IT MS 60 · <span class="nowrap">${fmtPhone(wa)}</span></small></span>
      <span class="help-wa">${WA_ICON}<span>Chat</span></span>
    </a>`).join('')}</div>`;
}
const HELP = { thread: null, admin: null, adminId: null, timer: null, badgeTimer: null, sending: false, notified: 0 };
const helpTime = iso => { const d = new Date(iso); const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }); };
const helpText = t => esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
function helpBubbles(msgs, adminView) {
  return msgs.map(m => {
    const mine = adminView ? m.from === 'admin' : m.from === 'user';
    const who = m.from === 'admin' ? 'Tim IT' + (m.admin ? ' · ' + esc(m.admin) : '') : adminView ? 'Taruna' : 'Kamu';
    return `<div class="help-msg ${mine ? 'mine' : 'theirs'}"><div class="help-bubble">${helpText(m.body)}</div>
      <small>${who} · ${helpTime(m.at)}${adminView && m.context ? `<br>📎 ${esc(ctxLabel(m.context))}${m.context.link ? ` · <a href="${esc(m.context.link)}" target="_blank" rel="noopener">buka</a>` : ''}` : ''}</small></div>`;
  }).join('');
}
function helpScrollEnd() { const l = document.querySelector('#helpBody .help-msgs'); if (l) l.scrollTop = l.scrollHeight; }
function helpSetBadge(n) { const b = document.getElementById('helpBadge'); b.hidden = !n; b.textContent = n > 9 ? '9+' : n || ''; }

// Taruna: satu percakapan per perangkat
function renderHelpUser() {
  const t = HELP.thread || { messages: [] }, c = helpContext();
  let name = ''; try { name = localStorage.getItem('akpol_help_name') || ''; } catch (e) {}
  document.getElementById('helpTitle').textContent = 'Butuh bantuan?';
  document.getElementById('helpSub').textContent = 'Kirim pesan ke Tim IT MS 60';
  document.getElementById('helpBody').innerHTML = `
    ${t.messages.length ? `<div class="help-msgs">${helpBubbles(t.messages, false)}</div>` + (t.status === 'closed' ? '<p class="help-note">✅ Ditandai selesai oleh Tim IT. Kirim pesan lagi bila masih ada masalah.</p>' : '')
      : '<p class="help-text">Materi tidak bisa dibuka, video macet, atau bingung cara pakainya? Tulis di sini. Balasan Tim IT muncul di panel ini.</p>'}
    <form class="help-form" onsubmit="event.preventDefault(); helpSend()">
      ${t.messages.length ? '' : `<input class="help-name" id="helpName" maxlength="60" placeholder="Nama (boleh dikosongkan)" value="${esc(name)}" autocomplete="name">`}
      <textarea id="helpInput" rows="3" maxlength="2000" placeholder="Tulis pesanmu…" required></textarea>
      <div class="help-send-row"><small title="${esc(c.link)}">📎 ${esc(ctxLabel(c))}</small><button class="btn primary small" type="submit" id="helpSendBtn">Kirim</button></div>
    </form>`;
  helpScrollEnd();
}
async function helpLoadUser(read) {
  try { const { thread } = await apiPost('helpThread', { visitor: VISITOR, read }); HELP.thread = thread; helpSetBadge(thread.unread); return thread; }
  catch (e) { return null; }
}
async function helpSend() {
  const input = document.getElementById('helpInput'), body = input.value.trim();
  if (!body || HELP.sending) return;
  const name = document.getElementById('helpName')?.value.trim();
  if (name !== undefined) try { localStorage.setItem('akpol_help_name', name); } catch (e) {}
  HELP.sending = true; document.getElementById('helpSendBtn').disabled = true;
  try {
    const { thread } = await apiPost('helpSend', { visitor: VISITOR, name: name ?? '', body, context: helpContext() });
    HELP.thread = thread; renderHelpUser(); toast('Pesan terkirim ke Tim IT', 'success');
    try { localStorage.setItem('akpol_help_used', '1'); } catch (e) {}
  } catch (e) { toast('Gagal mengirim: ' + e.message, 'error'); document.getElementById('helpSendBtn').disabled = false; }
  finally { HELP.sending = false; }
}

// Admin: kotak masuk dan balasan
async function renderHelpInbox() {
  HELP.adminId = null;
  document.getElementById('helpTitle').textContent = 'Pesan taruna';
  document.getElementById('helpSub').textContent = 'Kotak masuk · balas langsung di sini';
  try {
    const box = await apiPost('helpAdminInbox', {});
    HELP.admin = box; helpSetBadge(box.unread);
    if (HELP.adminId) return; // sudah membuka percakapan
    document.getElementById('helpBody').innerHTML = box.threads.length ? `<div class="help-inbox">${box.threads.map(t => `
      <button type="button" class="help-thread${t.unread ? ' unread' : ''}${t.status === 'closed' ? ' closed' : ''}" onclick="helpOpenThread('${t.id}')">
        <span class="help-avatar" aria-hidden="true">${esc((t.name || 'T').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>
        <span class="help-who"><b>${esc(t.name || 'Taruna')}${t.status === 'closed' ? ' <em>selesai</em>' : ''}</b><small>${t.lastFrom === 'admin' ? 'Kamu: ' : ''}${esc((t.last || '').slice(0, 70))}</small></span>
        <span class="help-when">${helpTime(t.updated)}${t.unread ? '<i></i>' : ''}</span>
      </button>`).join('')}</div>` : '<p class="help-text">Belum ada pesan dari taruna.</p>';
  } catch (e) { document.getElementById('helpBody').innerHTML = `<p class="help-text">Gagal memuat pesan: ${esc(e.message)}</p>`; }
}
async function helpOpenThread(id, quiet) {
  HELP.adminId = id;
  try {
    const { thread } = await apiPost('helpAdminThread', { id });
    if (HELP.adminId !== id) return;
    const keep = document.getElementById('helpReply')?.value || '';
    document.getElementById('helpSub').textContent = 'Percakapan dengan ' + (thread.name || 'taruna');
    apiPost('helpAdminInbox', {}).then(b => helpSetBadge(b.unread)).catch(() => {});
    document.getElementById('helpBody').innerHTML = `
      <div class="help-thread-head"><button type="button" class="link-btn" onclick="renderHelpInbox()">← Kotak masuk</button>
        <button type="button" class="link-btn" onclick="helpSetStatus('${id}', ${thread.status !== 'closed'})">${thread.status === 'closed' ? '↩ Buka lagi' : '✅ Tandai selesai'}</button></div>
      <div class="help-msgs">${helpBubbles(thread.messages, true)}</div>
      <form class="help-form" onsubmit="event.preventDefault(); helpSendReply('${id}')">
        <textarea id="helpReply" rows="3" maxlength="2000" placeholder="Tulis balasan…" required>${esc(keep)}</textarea>
        <div class="help-send-row"><small>Balasan muncul di panel Bantuan taruna</small><button class="btn primary small" type="submit" id="helpSendBtn">Balas</button></div>
      </form>`;
    helpScrollEnd();
    if (!quiet) document.getElementById('helpReply')?.focus({ preventScroll: true });
  } catch (e) { toast('Gagal membuka pesan: ' + e.message, 'error'); renderHelpInbox(); }
}
async function helpSendReply(id) {
  const ta = document.getElementById('helpReply'), body = ta.value.trim();
  if (!body || HELP.sending) return;
  HELP.sending = true; document.getElementById('helpSendBtn').disabled = true;
  try { await apiPost('helpAdminReply', { id, body }); ta.value = ''; await helpOpenThread(id, true); }
  catch (e) { toast('Gagal membalas: ' + e.message, 'error'); document.getElementById('helpSendBtn').disabled = false; }
  finally { HELP.sending = false; }
}
async function helpSetStatus(id, closed) {
  try { await apiPost('helpAdminStatus', { id, closed }); closed ? renderHelpInbox() : helpOpenThread(id, true); } catch (e) { toast(e.message, 'error'); }
}

// Panel dibuka: muat pesan dan perbarui tiap 15 detik · panel tertutup: cek balasan baru tiap 2 menit (tanda di tombol Bantuan)
async function helpRefresh() {
  const panel = document.getElementById('helpPanel');
  if (!SERVER || panel.hidden) return;
  if (isAdmin) { if (HELP.adminId) helpOpenThread(HELP.adminId, true); else renderHelpInbox(); }
  else {
    const before = HELP.thread?.messages.length || 0;
    const typing = document.getElementById('helpInput')?.value || '';
    if (await helpLoadUser(true)) {
      if ((HELP.thread.messages.length !== before) || !document.querySelector('#helpBody .help-form')) {
        renderHelpUser();
        const ta = document.getElementById('helpInput'); if (ta && typing) ta.value = typing;
      }
    }
  }
}
async function helpCheckBadge() {
  if (!SERVER || document.hidden || !document.getElementById('helpPanel').hidden) return;
  if (isAdmin) { try { const box = await apiPost('helpAdminInbox', {}); helpSetBadge(box.unread); } catch (e) {} return; }
  let used = null; try { used = localStorage.getItem('akpol_help_used'); } catch (e) {}
  if (!used) return; // belum pernah mengirim pesan: tidak perlu bertanya ke server
  const t = await helpLoadUser(false);
  if (t && t.unread && HELP.notified !== t.messages.length) { HELP.notified = t.messages.length; toast('💬 Tim IT membalas pesanmu — buka tombol Bantuan', 'info'); }
}
async function toggleHelp(force) {
  const panel = document.getElementById('helpPanel'), fab = document.getElementById('helpFab');
  const open = force ?? panel.hidden;
  panel.hidden = !open;
  fab.setAttribute('aria-expanded', String(open));
  clearInterval(HELP.timer);
  if (!open) return;
  if (!SERVER) { renderHelpContacts(); panel.querySelector('.help-contact')?.focus({ preventScroll: true }); return; }
  if (isAdmin) await renderHelpInbox();
  else {
    if (!HELP.thread) document.getElementById('helpBody').innerHTML = '<p class="help-text">Memuat…</p>';
    await helpLoadUser(true); renderHelpUser();
    document.getElementById('helpInput')?.focus({ preventScroll: true });
  }
  HELP.timer = setInterval(() => { if (!document.hidden) helpRefresh(); }, 15000);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !document.getElementById('helpPanel').hidden) { e.stopImmediatePropagation(); toggleHelp(false); document.getElementById('helpFab').focus(); }
}, true);
document.addEventListener('click', e => {
  const panel = document.getElementById('helpPanel');
  if (!panel.hidden && !e.target.closest('#helpPanel, #helpFab, .footer-help, [data-help], .toast-container')) toggleHelp(false);
});

function pjChips(mapelName) {
  return mapelPJ(mapelName).map(p => p.wa
    ? `<span class="pj-chip"><span class="pj-name">${esc(p.name)}</span><span class="pj-phone">${fmtPhone(p.wa)}</span><a class="pj-wa" href="${esc(waLink(p.wa, p.name, mapelName))}" target="_blank" rel="noopener" aria-label="Chat WhatsApp ${esc(p.name)}">${WA_ICON}<span>WhatsApp</span></a></span>`
    : `<span class="pj-chip"><span class="pj-name">${esc(p.name)}</span></span>`).join('');
}
function mapelBadge(name) { for (const [re, f] of MAPEL_BADGE) if (re.test(name)) return f; return null; }
function mapelArt(name, size, cls = '') {
  const f = mapelBadge(name);
  if (!f) return kentung(poseFor(name), size, cls);
  const src = 'assets/mapel/' + f;
  return `<img class="k-sticker mapel-badge ${cls}" src="${src}-s.webp" srcset="${src}-s.webp 180w, ${src}.webp 360w" sizes="${size}px" alt="" width="360" height="355" style="--k:${size}px" loading="lazy" decoding="async" draggable="false">`;
}

// Judul video tanpa ekstensi file (.mp4, .webm, ...)
function vTitle(item) { return isYoutube(item) ? item.name : item.name.replace(/\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i, ''); }
function isYoutube(item) { return !!item.url && item.mime === 'video/youtube'; }
function ytId(item) { const m = String(item.url||'').match(/[?&]v=([A-Za-z0-9_-]{11})/); return m ? m[1] : ''; }
// Ambil ID video dari berbagai bentuk link YouTube
function parseYoutube(link) {
  const m = String(link).trim().match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}
function videoThumb(item, w) {
  if (isYoutube(item)) return `https://i.ytimg.com/vi/${ytId(item)}/hqdefault.jpg`;
  if (SERVER) return item.thumb || 'data:,'; // 'data:,' gagal dimuat → onerror menampilkan ikon
  return `https://drive.google.com/thumbnail?id=${item.drive_id}&sz=w${w||640}`;
}
function hasFile(item) { return !!item && (SERVER ? !!item.src : !!item.drive_id); }

function getFileType(item) {
  if (item.is_folder) return 'folder';
  if (isYoutube(item) || String(item.mime||'').startsWith('video/')) return 'vid';
  const e = itemExt(item);
  if (['jpg','jpeg','png','gif','webp','svg','bmp','ico'].includes(e)) return 'img';
  if (e === 'pdf') return 'pdf';
  if (['mp4','mkv','avi','mov','webm','ogv'].includes(e)) return 'vid';
  if (['mp3','wav','ogg','flac','aac','m4a'].includes(e)) return 'aud';
  if (['doc','docx','ppt','pptx','xls','xlsx'].includes(e)) return 'office';
  if (['txt','md','csv','json','js','html','css','xml','py','java','c','cpp','ts'].includes(e)) return 'txt';
  return 'other';
}

function getIconClass(item) {
  const t = getFileType(item);
  if (t === 'folder') return 'folder';
  if (t === 'img') return 'img';
  if (t === 'pdf') return 'pdf';
  if (t === 'vid') return 'vid';
  if (t === 'aud') return 'aud';
  const e = itemExt(item);
  if (['ppt','pptx'].includes(e)) return 'ppt';
  if (['xls','xlsx','csv'].includes(e)) return 'xls';
  if (t === 'office' || t === 'txt') return 'doc';
  return 'other';
}

const FOLDER_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.7c.7 0 1.3.3 1.8.8L12.4 6.3h6.1A2.5 2.5 0 0 1 21 8.8v8.7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>';
function getIconLabel(item) {
  if (item.is_folder) return FOLDER_SVG;
  const e = itemExt(item);
  const t = getFileType(item);
  if (t === 'img') return 'IMG';
  if (t === 'pdf') return 'PDF';
  if (t === 'vid') return isYoutube(item) ? '▶' : 'VID';
  if (t === 'aud') return '🎵';
  if (['doc','docx'].includes(e)) return 'DOC';
  if (['ppt','pptx'].includes(e)) return 'PPT';
  if (['xls','xlsx'].includes(e)) return 'XLS';
  if (['txt','md'].includes(e)) return 'TXT';
  return e.toUpperCase().slice(0,3) || '…';
}

// Pesan singkat dari Kentung. type: success | error | info
function toast(msg, type='success') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = kentung(type === 'error' ? 'cry' : type === 'info' ? 'point' : 'thumbs', 46) + '<span></span>';
  el.lastChild.textContent = msg;
  const box = document.getElementById('toastContainer');
  box.appendChild(el);
  while (box.children.length > 3) box.firstChild.remove();
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  el.onclick = close; // ketuk untuk menutup lebih cepat
  setTimeout(close, type === 'error' ? 5200 : 3600);
}

// ——— Modal ———
let modalReturnFocus = null;
function openModal(id, focusEl) {
  const m = document.getElementById(id);
  if (m.style.display === 'none') modalReturnFocus = document.activeElement;
  m.style.display = 'flex';
  // Fokus langsung (bukan lewat timer): keyboard HP ikut terbuka, dan ketikan cepat tidak salah kolom
  (focusEl || m.querySelector('.modal-body input:not([type=file]):not([type=checkbox]), .modal-footer .btn.primary, .modal-footer .btn'))?.focus();
}
function hideModal(id) {
  const m = document.getElementById(id);
  if (m.style.display === 'none') return;
  m.style.display = 'none';
  m.dispatchEvent(new CustomEvent('modal-close'));
  if (modalReturnFocus && modalReturnFocus.isConnected) modalReturnFocus.focus({ preventScroll: true });
  modalReturnFocus = null;
}
function openModalEl() { return [...document.querySelectorAll('.modal-overlay')].reverse().find(m => m.style.display !== 'none'); }
// Esc menutup modal yang sedang terbuka (sebelum pemutar/penampil ikut tertutup)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const m = openModalEl();
  if (m) { e.stopImmediatePropagation(); hideModal(m.id); }
}, true);
// Pengganti confirm() bawaan browser. Hasil: Promise<boolean>
function askConfirm({ title, text = '', ok = 'Ya', cancel = 'Batal', pose = 'please', danger = false }) {
  return new Promise(resolve => {
    const m = document.getElementById('confirmModal');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmText').textContent = text;
    document.getElementById('confirmSticker').innerHTML = kentung(pose, 128, 'modal-sticker k-pop');
    const okBtn = document.getElementById('confirmOk'), cancelBtn = document.getElementById('confirmCancel');
    okBtn.textContent = ok; cancelBtn.textContent = cancel;
    okBtn.className = 'btn ' + (danger ? 'danger' : 'primary');
    let done = false;
    const finish = v => {
      if (done) return;
      done = true;
      m.removeEventListener('modal-close', onClose);
      okBtn.onclick = cancelBtn.onclick = null;
      hideModal('confirmModal');
      resolve(v);
    };
    const onClose = () => finish(false);
    okBtn.onclick = () => finish(true);
    cancelBtn.onclick = () => finish(false);
    m.addEventListener('modal-close', onClose);
    openModal('confirmModal', cancelBtn);
  });
}

function showNewFolderModal() {
  if (needAdmin()) return;
  document.getElementById('folderNameInput').value = '';
  document.getElementById('folderModalWhere').textContent = 'Dibuat di: ' + folderPathName(currentFolderId());
  openModal('folderModal');
}

// ——— API (server sendiri atau Google Apps Script) ———
function apiReady() { return SERVER || /^https:\/\/script\.google\.com\//.test(API_URL); }
async function apiCall(res) {
  let r;
  try { r = await res; }
  catch (e) { throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet.'); }
  const data = await r.json().catch(() => { throw new Error('Respon server tidak valid (HTTP ' + r.status + ')'); });
  if (!data.ok) {
    if (SERVER && r.status === 401 && isAdmin) setAdmin(false, null);
    const err = new Error(data.error || 'Terjadi kesalahan di server');
    err.status = r.status;
    throw err;
  }
  return data;
}
// Apps Script: body dikirim sebagai text/plain agar tidak ada preflight CORS.
// Server sendiri: JSON biasa (asal yang sama, cookie sesi admin ikut terkirim).
function apiPost(action, body) {
  const headers = SERVER ? { 'Content-Type': 'application/json' } : undefined;
  return apiCall(fetch(API_URL, { method: 'POST', headers, body: JSON.stringify({ action, ...body }) }));
}
function sortItems(list) {
  return list.sort((a, b) => (b.is_folder - a.is_folder) || String(b.created_at).localeCompare(String(a.created_at)));
}
async function dbSelect() {
  let d;
  // no-cache: browser bertanya "ada perubahan?" (ETag); bila tidak, server menjawab 304 tanpa mengirim ulang daftar
  try { d = await apiCall(fetch(API_URL + '?action=list' + (ADMIN_SPACE ? '&space=admin' : ''), SERVER ? { cache: 'no-cache' } : undefined)); }
  catch (e) {
    if (ADMIN_SPACE && e.status === 401) { setAdmin(false, null); return []; } // belum masuk: halaman menampilkan ajakan masuk
    throw e;
  }
  serverVersion = d.version || 1;
  driveRootId = d.drive_folder || null;
  if (SERVER) setAdmin(!!d.admin, d.user);
  return sortItems(d.items);
}

// ——— Statistik pengunjung ———
// Tiap perangkat punya kode acak (bukan nama/akun) supaya satu orang dihitung sekali. Server tidak menghitung admin.
const VISITOR = (() => {
  try {
    let v = localStorage.getItem('akpol_vid');
    if (!v) { v = (crypto.randomUUID ? crypto.randomUUID() : uid() + uid()).replace(/-/g, ''); localStorage.setItem('akpol_vid', v); }
    return v;
  } catch (e) { return 'tmp' + uid(); }
})();
const DEVICE = (() => {
  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
  return /Mobi|iPhone|Android/i.test(ua) ? 'hp' : 'laptop';
})();
function track(kind, item) {
  if (!SERVER) return;
  fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ action: 'track', kind, item, visitor: VISITOR, device: DEVICE }) }).catch(() => {});
}
// Dashboard statistik (?page=stats)
let statsBooted = false, statsTimer = null;
async function loadStatsPage() {
  const el = document.getElementById('statsView');
  document.body.classList.remove('is-loading');
  clearTimeout(statsTimer);
  if (!el.dataset.ready) el.innerHTML = stateCard('run', 'Menghitung statistik…', '', '', 'is-busy');
  try {
    const me = await apiPost('me', {});
    setAdmin(!!me.admin, me.user);
    statsBooted = true;
    if (!me.admin) {
      el.dataset.ready = '';
      el.innerHTML = stateCard('think', 'Khusus admin', 'Masuk sebagai admin untuk melihat statistik web.', '<button class="btn primary" onclick="showLoginModal()">Masuk admin</button>');
      return;
    }
    const [{ stats }, { renderStatsDashboard }] = await Promise.all([
      apiPost('stats', {}),
      import(new URL('assets/stats.mjs?v=1', location.href).href),
    ]);
    renderStatsDashboard(el, stats, { esc, fmtSize });
    el.dataset.ready = '1';
  } catch (e) {
    statsBooted = true;
    if (!el.dataset.ready) el.innerHTML = stateCard('cry', 'Gagal memuat statistik', esc(e.message), '<button class="btn primary" onclick="loadStatsPage()">Coba lagi</button>');
  }
  // perbarui tiap menit selama halaman dilihat
  const again = () => { statsTimer = setTimeout(() => (document.hidden ? again() : loadStatsPage()), 60000); };
  again();
}

// ——— Admin (server sendiri): hanya admin yang boleh upload / pindah / hapus ———
let isAdmin = !SERVER; // mode Google Drive: semua orang boleh (seperti sebelumnya)
function canEdit() { return isAdmin; }
// ?masuk=rekap-apel: halaman khusus admin meminta masuk dulu, lalu kembali ke halaman itu
const AFTER_LOGIN = { 'rekap-apel': '/rekap-apel' }[new URLSearchParams(location.search).get('masuk')] || null;
let afterLoginAsked = false;
function setAdmin(on, user) {
  const changed = isAdmin !== on;
  isAdmin = on;
  document.body.classList.toggle('is-admin', on);
  if (SERVER && AFTER_LOGIN) {
    if (on) { location.replace(AFTER_LOGIN); return; }
    if (!afterLoginAsked) { afterLoginAsked = true; setTimeout(() => { showLoginModal(); toast('Halaman Rekap Apel khusus admin — silakan masuk', 'info'); }, 0); }
  }
  if (SERVER) document.getElementById('adminName').textContent = on ? 'Keluar (' + (user || 'admin') + ')' : 'Keluar';
  if (changed && currentView === 'stats') { if (statsBooted) loadStatsPage(); return; }
  if (SERVER) subwebLinks();
  if (currentView === 'portal' || currentView === 'tugas') { if (changed && loaded) subwebRefresh(); return; }
  if (changed && ADMIN_SPACE) { if (!on) allItems = []; else if (loaded) { loadAndRender(); return; } }
  if (changed && loaded) { renderBreadcrumb(); renderStats(); renderFiles(); }
  if (changed && on) checkHealth();
}
function needAdmin() {
  if (canEdit()) return false;
  toast('Masuk sebagai admin dulu untuk mengubah materi', 'error');
  showLoginModal();
  return true;
}
function showLoginModal() {
  document.getElementById('loginErr').textContent = '';
  document.getElementById('loginPass').value = '';
  openModal('loginModal', document.getElementById(document.getElementById('loginUser').value ? 'loginPass' : 'loginUser'));
}
async function loginAdmin() {
  const username = document.getElementById('loginUser').value.trim();
  const password = document.getElementById('loginPass').value;
  const btn = document.getElementById('loginBtn');
  if (!username || !password) { document.getElementById('loginErr').textContent = 'Isi nama dan kata sandi'; return; }
  btn.disabled = true;
  try {
    const { user } = await apiPost('login', { username, password });
    hideModal('loginModal');
    setAdmin(true, user);
    toast('Siap! Masuk sebagai ' + user);
  } catch (e) {
    document.getElementById('loginErr').textContent = e.message;
  } finally { btn.disabled = false; }
}
async function logoutAdmin() {
  try { await apiPost('logout', {}); } catch (e) { /* tetap keluar di tampilan */ }
  setAdmin(false, null);
  toast('Sudah keluar');
}
// Peringatan untuk admin: disk hampir penuh, file gagal diproses
async function checkHealth() {
  if (!SERVER || !isAdmin) return;
  try {
    const h = await (await fetch('api/health', { cache: 'no-store' })).json();
    if (h.lowDisk && h.disk) toast('Disk server hampir penuh: sisa ' + fmtSize(h.disk.free), 'error');
    if (h.failed && h.failed.length) toast(h.failed.length + ' file gagal diproses — lihat tanda ⚠️ di daftar materi', 'error');
  } catch (e) { /* abaikan */ }
}

// Daftar materi & kursus selalu ikut terbarui tanpa muat ulang halaman:
// tiap 4 dtk selama ada file yang diproses server, selain itu tiap 60 dtk selama halaman dibuka (304 bila tidak berubah).
let pollTimer = null;
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (!SERVER || ['portal', 'tugas', 'stats'].includes(currentView)) return;
  const busy = allItems.some(i => i.status === 'processing');
  if (document.hidden && !busy) return; // tab tidak dilihat → berhenti; dilanjutkan saat dibuka lagi
  pollTimer = setTimeout(async () => {
    try {
      const fresh = await dbSelect();
      const sig = l => JSON.stringify(l.map(i => [i.id, i.name, i.folder_id, i.status, i.progress, i.thumb, i.hls, i.preview]));
      const changed = sig(fresh) !== sig(allItems);
      const known = new Set(allItems.map(i => i.id));
      const newVideos = fresh.filter(i => !known.has(i.id) && getFileType(i) === 'vid').length;
      allItems = fresh;
      if (changed) {
        // jangan ganggu pengguna yang sedang menyeret file
        if (!dragItemId) { renderStats(); renderFiles(); }
        if (W.item) { const cur = allItems.find(i => i.id === W.item.id); if (cur) { W.item = cur; renderUpnext(); } }
        if (newVideos && !isAdmin) toast(newVideos + ' video baru ditambahkan ke kursus', 'info');
      }
    } catch (e) { /* coba lagi nanti */ }
    schedulePoll();
  }, delay ?? (busy ? (document.hidden ? 15000 : 4000) : 60000)); // tanpa proses berjalan: cukup tiap menit
}
// Label status proses untuk satu file
function procLabel(item) {
  if (!SERVER || item.is_folder || isYoutube(item)) return '';
  if (item.status === 'processing') return 'Memproses' + (item.progress ? ' ' + item.progress + '%' : '…');
  if (item.status === 'failed') return 'Gagal diproses';
  return '';
}
async function retryItem(id) {
  try {
    const { item } = await apiPost('retry', { id });
    const i = allItems.findIndex(x => x.id === id);
    if (i >= 0) allItems[i] = item;
    renderFiles(); schedulePoll();
    toast('"' + item.name + '" diproses ulang');
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

// Tampilkan satu kartu keadaan saja (memuat / gagal / belum diatur) menggantikan isi halaman
function showStatus(html) {
  document.body.classList.remove('at-home', 'is-loading');
  document.getElementById('homeView').hidden = true;
  document.getElementById('folderHead').hidden = true;
  if (currentView === 'videos') { document.getElementById('videoGrid').innerHTML = html.replace('state-card', 'state-card course-empty'); return; }
  document.getElementById('listView').hidden = false;
  document.getElementById('fileListBody').innerHTML = html;
}

async function loadAndRender() {
  if (currentView === 'stats') { tugasLoad().catch(() => {}); return loadStatsPage(); }
  if (currentView === 'portal' || currentView === 'tugas') return loadSubweb();
  if (!apiReady()) {
    showStatus(stateCard('laptop', 'Server belum diatur', 'Isi <code>DRIVE_API_URL</code> di index.html dengan URL Web App Google Apps Script (lihat SETUP.md).'));
    return;
  }
  try {
    allItems = await dbSelect();
    loaded = true;
    document.body.classList.remove('is-loading');
    const f = folderFromUrl();
    if (f) currentPath = pathTo(f);
    renderBreadcrumb(); renderStats(); renderFiles();
    schedulePoll();
    if (SERVER && currentView === 'files') tugasLoad().then(() => { renderTugasHome(); renderFolderTugas(); }).catch(() => {}); // tugas aktif di beranda & folder mapel
    else if (SERVER) tugasLoad().catch(() => {});
    if (!SERVER && serverVersion >= 3) syncFromDrive(false);
    const m = location.hash.match(/^#v=(.+)$/);
    if (m && allItems.some(i => i.id === decodeURIComponent(m[1]))) { W.deepLink = true; openWatch(decodeURIComponent(m[1]), false); }
  } catch(e) {
    showStatus(stateCard('cry', 'Gagal memuat', esc(e.message), '<button class="btn primary" onclick="retryLoad()">Coba lagi</button> <button class="btn" data-help onclick="toggleHelp(true)">💬 Minta bantuan</button>'));
  }
}
function retryLoad() {
  showStatus(stateCard('run', 'Sebentar, lagi diambilkan…', '', '', 'is-busy'));
  loadAndRender();
}

// ——— Folder: navigasi + riwayat browser (tombol Kembali di HP membawa ke folder sebelumnya) ———
function pathTo(id) {
  const out = [], seen = new Set();
  let f = allItems.find(i => i.id === id && i.is_folder);
  while (f && !seen.has(f.id)) { seen.add(f.id); out.unshift({ id: f.id, name: f.name }); f = allItems.find(i => i.id === f.folder_id); }
  return out;
}
function folderUrl(id) {
  const u = new URL(location.href);
  u.hash = '';
  if (id) u.searchParams.set('f', id); else u.searchParams.delete('f');
  if (SERVER && !u.searchParams.get('page')) u.searchParams.set('page', 'materi'); // tanpa "page", alamat ini adalah portal
  return u.pathname + u.search;
}
function folderFromUrl() {
  const f = new URLSearchParams(location.search).get('f');
  return f && allItems.some(i => i.id === f && i.is_folder) ? f : null;
}
const scrollMemo = new Map(); // posisi gulir tiap folder, dipulihkan saat kembali
function jumpScroll(y) { window.scrollTo({ top: y, behavior: 'instant' }); }
function setFolder(id, { push = true, restore = false } = {}) {
  scrollMemo.set(currentFolderId() || '', scrollY);
  currentPath = id ? pathTo(id) : [];
  document.getElementById('searchInput').value = '';
  document.getElementById('searchClear').hidden = true;
  if (push && folderUrl(id) !== location.pathname + location.search) history.pushState({ f: id || null }, '', folderUrl(id));
  renderBreadcrumb(); renderStats(); renderFiles();
  if (restore && scrollMemo.has(id || '')) return jumpScroll(scrollMemo.get(id || ''));
  // Folder baru: mulai dari atas. Di halaman Upload cukup sampai kepala daftar (panduan upload tidak perlu dilewati lagi).
  const top = isManageView()
    ? Math.max(0, document.getElementById('folderHead').getBoundingClientRect().top + scrollY - document.querySelector('header').offsetHeight - 14)
    : 0;
  if (scrollY > top) jumpScroll(top);
}
function navigateTo(idx) { setFolder(idx === -1 ? null : currentPath[idx].id, { restore: true }); }
function openFolder(id) { if (allItems.some(i => i.id === id && i.is_folder)) setFolder(id); }
// Kartu mapel adalah link biasa (bisa dibuka di tab baru); klik biasa berpindah tanpa memuat ulang
function openFolderLink(e, id) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return true;
  e.preventDefault();
  openFolder(id);
  return false;
}
function goUp() {
  if (searchQuery()) return clearSearch();
  setFolder(currentPath.length >= 2 ? currentPath[currentPath.length - 2].id : null, { restore: true });
}
window.addEventListener('popstate', () => {
  if (!loaded) return;
  const f = folderFromUrl();
  if ((f || null) !== currentFolderId()) setFolder(f, { push: false, restore: true });
});
function jumpTo(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return false;
}

// ——— Pencarian (semua folder sekaligus) dan urutan ———
function searchQuery() { return document.getElementById('searchInput').value.trim().toLowerCase(); }
let searchTimer = null;
function onSearchInput() {
  document.getElementById('searchClear').hidden = !document.getElementById('searchInput').value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (!loaded) return; renderBreadcrumb(); renderStats(); renderFiles(); }, 90);
}
function clearSearch() {
  const input = document.getElementById('searchInput');
  input.value = '';
  onSearchInput();
  input.focus();
}
function sortMode() { return store('akpol_sort', 'name'); }
function setSort(mode) { storeSet('akpol_sort', mode); renderFiles(); }
// Subfolder tiap mapel selalu tampil dengan urutan ini, apa pun pilihan urutan
const SUB_ORDER = ['materi dosen', 'tentir pdf', 'tentir ppt', 'video'];
const subRank = i => { const k = i.is_folder ? SUB_ORDER.indexOf(i.name.trim().toLowerCase()) : -1; return k < 0 ? 99 : k; };
function sortList(list) {
  const byNew = sortMode() === 'new';
  return list.sort((a, b) => (b.is_folder - a.is_folder) || (subRank(a) - subRank(b))
    || (byNew && !a.is_folder ? String(b.created_at).localeCompare(String(a.created_at)) : 0)
    || natCmp(a.name, b.name));
}
function getVisible() {
  const q = searchQuery();
  if (q) {
    const rank = i => (i.name.toLowerCase().startsWith(q) ? 0 : 1);
    return allItems.filter(i => i.name.toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b) || (b.is_folder - a.is_folder) || natCmp(a.name, b.name));
  }
  const fid = currentFolderId();
  return sortList(allItems.filter(i => (i.folder_id||null)===fid));
}

function renderBreadcrumb() {
  const el = document.getElementById('breadcrumb');
  let html = `<button type="button" class="breadcrumb-item ${currentPath.length===0?'active':''}" onclick="navigateTo(-1)">${ROOT_NAME}</button>`;
  currentPath.forEach((p,i) => {
    const isLast = i===currentPath.length-1;
    html += `<span class="breadcrumb-sep" aria-hidden="true">›</span><button type="button" class="breadcrumb-item ${isLast?'active':''}" ${isLast?'aria-current="page"':''} onclick="navigateTo(${i})">${esc(p.name)}</button>`;
  });
  el.innerHTML = html;
}

function renderStats() {
  const el = document.getElementById('statsBar');
  if (currentView === 'videos') { el.innerHTML = ''; return; }
  const q = searchQuery();
  if (q) {
    const count = allItems.reduce((n, item) => n + Number(item.name.toLowerCase().includes(q)), 0);
    el.innerHTML = `<span class="stat"><strong>${count}</strong> hasil di semua folder</span>`;
    return;
  }
  const vis = allItems.filter(i => (i.folder_id||null)===currentFolderId());
  const files = vis.filter(i=>!i.is_folder);
  const folders = vis.filter(i=>i.is_folder);
  const vids = files.filter(i => getFileType(i) === 'vid').length;
  const total = files.reduce((a,f)=>a+(f.size||0),0);
  const chips = [];
  if (folders.length) chips.push(`<span class="stat"><strong>${folders.length}</strong> folder</span>`);
  if (vids) chips.push(`<span class="stat"><strong>${vids}</strong> video</span>`);
  if (files.length - vids) chips.push(`<span class="stat"><strong>${files.length - vids}</strong> dokumen</span>`);
  if (total && isManageView()) chips.push(`<span class="stat">${fmtSize(total)}</span>`);
  el.innerHTML = chips.join('');
}

// Kepala daftar: judul folder / hasil pencarian, tombol kembali, urutan, tujuan upload
function renderFolderHead() {
  renderFolderExams();
  renderFolderTugas();
  const q = searchQuery();
  const cur = currentPath[currentPath.length - 1];
  const gated = isManageView() && !canEdit();
  document.getElementById('folderHead').hidden = gated;
  document.getElementById('folderHead').classList.toggle('has-kentung', !!(q || cur));
  document.getElementById('toolbar').hidden = gated;
  document.getElementById('folderTitle').textContent = q ? `Hasil untuk “${document.getElementById('searchInput').value.trim()}”` : cur ? cur.name : ROOT_NAME;
  document.getElementById('backBtn').hidden = !q && !cur;
  document.getElementById('backBtn').setAttribute('aria-label', q ? 'Tutup hasil pencarian' : 'Kembali ke folder sebelumnya');
  document.getElementById('breadcrumb').hidden = !!q || !cur;
  document.getElementById('sortToggle').hidden = !!q;
  document.getElementById('quizBtn').hidden = !(QUIZ_ENABLED && SERVER && !ADMIN_SPACE && cur && !q && (quizSources(cur.id).length || quizBankSlug(cur)));
  const mapel = currentPath[0];
  document.getElementById('tentirQuizBtn').hidden = !(QUIZ_ENABLED && SERVER && !ADMIN_SPACE && mapel && !q && quizSources(mapel.id, { tentir: true }).length);
  document.querySelectorAll('#sortToggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sort === sortMode())));
  document.getElementById('folderKentung').innerHTML = q ? kentung('think', 88) : cur ? mapelArt(currentPath[0].name, 96) : '';
  const pj = !q && cur ? mapelPJ(currentPath[0].name) : [];
  document.getElementById('folderPJ').hidden = !pj.length;
  document.getElementById('folderPJ').innerHTML = pj.length ? `<span class="pj-label">Penanggung jawab</span>${pjChips(currentPath[0].name)}` : '';
  document.getElementById('dzDest').textContent = cur ? currentPath.map(p => p.name).join(' › ') : ROOT_NAME + ' (paling atas)';
}

function configurePage() {
  const isVideo = currentView === 'videos';
  const isUpload = isManageView();
  document.body.dataset.page = currentView;
  document.body.classList.add('is-loading');
  document.body.classList.toggle('at-home', currentView === 'files' && !new URLSearchParams(location.search).get('f'));
  document.getElementById('pageHead').hidden = !(isVideo || isUpload);
  document.getElementById('uploadTools').hidden = !isUpload;
  document.getElementById('dropZone').style.display = isUpload ? '' : 'none';
  document.getElementById('listView').hidden = isVideo;
  document.getElementById('videoGrid').style.display = isVideo ? '' : 'none';
  document.getElementById('searchInput').placeholder = isVideo ? 'Cari kursus atau pelajaran…' : 'Cari materi, video, atau mapel…';
  document.getElementById('dzKentung').innerHTML = kentung('laptop', 112);
  document.querySelectorAll('nav [data-page]').forEach(link => {
    if (link.dataset.page === currentView) link.setAttribute('aria-current', 'page');
  });
  document.body.dataset.sub = SUBWEB;
  document.querySelectorAll('a[data-sub]').forEach(a => { if (a.dataset.sub === SUBWEB) a.setAttribute('aria-current', 'page'); });
  if (SERVER) { // "./" sekarang portal; beranda Bahan Pelajaran pindah ke ?page=materi
    document.querySelectorAll('a[data-page="files"]').forEach(a => { a.href = '?page=materi'; });
    document.querySelector('header .logo').setAttribute('aria-label', 'Manggala Satya 60, ke beranda portal');
    if (SUBWEB !== 'bahan') {
      document.querySelector('.logo-title').textContent = SUBWEB === 'tugas' ? 'Tugas' : 'Manggala Satya';
      document.querySelector('.logo-sub').textContent = SUBWEB === 'tugas' ? 'MANGGALA SATYA' : 'PORTAL TARUNA · MS 60';
    }
  }
  if (currentView === 'portal' || currentView === 'tugas') {
    const portal = currentView === 'portal';
    document.getElementById('listView').hidden = true;
    document.getElementById(portal ? 'portalView' : 'tugasView').hidden = false;
    document.getElementById('pageHead').hidden = false;
    document.getElementById('pageEyebrow').textContent = portal ? 'MANGGALA SATYA 60' : 'TIM AKADEMIK MS 60';
    document.getElementById('pageTitle').textContent = portal ? document.getElementById('heroBubble').textContent : 'Tugas kuliah';
    document.getElementById('pageSub').textContent = portal
      ? 'Pilih ruangnya: Bahan Pelajaran untuk belajar, Tugas untuk tahu apa yang harus dikumpulkan dan kapan.'
      : 'Semua tugas dari tiap mapel dan tenggatnya, dicatat Tim Akademik. Ketinggalan di kelas atau lupa? Cek di sini, lalu tandai yang sudah dikerjakan.';
    document.getElementById('pageKentung').innerHTML = kentung(portal ? 'salute' : 'point', 150, 'k-bob');
    document.title = portal ? 'Manggala Satya 60 — Portal Taruna' : 'Tugas — Manggala Satya 60';
    return;
  }
  if (currentView === 'stats') { // dashboard statistik (khusus admin)
    document.getElementById('listView').hidden = true;
    document.getElementById('statsView').hidden = false;
    document.getElementById('pageHead').hidden = false;
    document.getElementById('pageEyebrow').textContent = 'KHUSUS ADMIN';
    document.getElementById('pageTitle').textContent = 'Statistik web';
    document.getElementById('pageSub').textContent = 'Berapa taruna yang membuka web, materi dan video apa yang paling sering dibuka, lewat WiFi kampus atau internet, dan jam berapa paling ramai.';
    document.getElementById('pageKentung').innerHTML = kentung('laptop', 150, 'k-bob');
    document.title = 'Statistik — Bahan Pelajaran';
    return;
  }
  if (isVideo || isUpload) {
    // Mode Google Drive tidak punya admin: semua orang boleh menambah materi
    document.getElementById('pageEyebrow').textContent = isVideo ? 'KURSUS VIDEO' : ADMIN_SPACE ? '🔒 MATERI ADMIN' : SERVER ? 'KHUSUS ADMIN' : 'BERBAGI MATERI';
    document.getElementById('pageTitle').textContent = isVideo ? 'Tonton, ikuti, tuntaskan.' : ADMIN_SPACE ? 'Materi khusus admin' : 'Tambah materi baru';
    document.getElementById('pageSub').textContent = ADMIN_SPACE
      ? 'File di sini tidak tampil di halaman Materi dan hanya bisa dibuka dari halaman ini oleh admin yang sudah masuk. Taruna tidak bisa melihat atau membukanya, walau punya link-nya.'
      : isVideo
      ? 'Setiap folder berisi video menjadi satu kursus. Progresmu tersimpan di perangkat ini.'
      : 'Buka folder tujuan, lalu seret file ke kotak upload. ' + (SERVER ? 'Video otomatis dibuatkan versi 1080p–360p.' : 'File tersimpan di Google Drive.');
    document.getElementById('pageKentung').innerHTML = kentung(isVideo ? 'game' : 'laptop', 150, 'k-bob');
    document.title = (isVideo ? 'Kursus' : ADMIN_SPACE ? 'Materi Admin' : 'Upload materi') + ' — Bahan Pelajaran';
  }
}

function courseLessons(folderId) {
  return allItems.filter(item => getFileType(item) === 'vid' && (item.folder_id || null) === (folderId || null))
    .sort((a, b) => a.name.localeCompare(b.name, 'id', { numeric: true, sensitivity: 'base' }));
}
function lessonComplete(id) { return store('akpol_completed', {})[id] === true; }
function setLessonComplete(id, on) {
  const completed = store('akpol_completed', {});
  if (on) completed[id] = true; else delete completed[id];
  storeSet('akpol_completed', completed);
}
// Video di "Lantas › Video" tampil sebagai kursus "Lantas" (subfolder Video dibuat untuk tiap mapel)
function courseName(folderId) { return folderId ? folderPathName(folderId).replace(/ › Video$/i, '') : 'Video pembelajaran umum'; }
function toggleLessonComplete() {
  if (!W.item) return;
  setLessonComplete(W.item.id, !lessonComplete(W.item.id));
  renderUpnext();
}
function previousLesson() {
  if (!W.item) return;
  const lessons = courseLessons(W.item.folder_id);
  const previous = lessons[lessons.findIndex(item => item.id === W.item.id) - 1];
  if (previous) openWatch(previous.id);
}

function folderPathName(folderId) {
  const parts = [];
  let f = allItems.find(i=>i.id===folderId);
  while (f) { parts.unshift(f.name); f = allItems.find(i=>i.id===f.folder_id); }
  return parts.length ? parts.join(' › ') : ROOT_NAME;
}

// ——— "Lanjutkan belajar": video yang belum selesai ditonton di perangkat ini ———
function continueCards() {
  const pos = store('akpol_pos', {});
  return allItems
    .filter(v => getFileType(v) === 'vid' && pos[v.id] && pos[v.id].d > 0 && pos[v.id].t > 3 && pos[v.id].t < pos[v.id].d * 0.95 && !lessonComplete(v.id))
    .sort((a, b) => (pos[b.id].u || 0) - (pos[a.id].u || 0)).slice(0, 4)
    .map(v => {
      const p = pos[v.id];
      return `<a class="continue-card" href="#v=${encodeURIComponent(v.id)}">
        <span class="cc-thumb"><img src="${videoThumb(v, 320)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"><span class="watched-bar"><i style="width:${Math.round(p.t / p.d * 100)}%"></i></span></span>
        <span class="cc-text"><b>${esc(vTitle(v))}</b><small>${esc(courseName(v.folder_id))} · sisa ${fmtTime(p.d - p.t)}</small></span>
        <span class="cc-go" aria-hidden="true"></span>
      </a>`;
    }).join('');
}

function renderVideos() {
  const grid = document.getElementById('videoGrid');
  const search = searchQuery();
  document.getElementById('dragHint').style.display = 'none';
  document.getElementById('dropToParent').classList.remove('visible');
  const folders = [...new Set(allItems.filter(item => getFileType(item) === 'vid').map(item => item.folder_id || null))];
  const courses = folders.map(folder => ({ name: courseName(folder), lessons: courseLessons(folder) }))
    .filter(course => course.name.toLowerCase().includes(search) || course.lessons.some(item => item.name.toLowerCase().includes(search)))
    .sort((a,b) => natCmp(a.name, b.name));
  if (!courses.length) {
    grid.innerHTML = search
      ? stateCard('think', 'Kursus tidak ditemukan', `Tidak ada kursus atau pelajaran dengan kata “${esc(search)}”.`, '<button class="btn" onclick="clearSearch()">Hapus pencarian</button>', 'course-empty')
      : stateCard('guitar', 'Belum ada kursus video', 'Video pembelajaran akan muncul di sini setelah admin menambahkannya.', canEdit() ? '<a class="btn primary" href="?page=upload">Tambahkan video pertama</a>' : '', 'course-empty');
    return;
  }
  const cont = search ? '' : continueCards();
  const pos = store('akpol_pos', {});
  grid.innerHTML = (cont ? `<section class="home-section in-grid" aria-label="Lanjutkan belajar"><div class="sec-head"><h2>Lanjutkan belajar</h2><span class="sec-note">Tersimpan di perangkat ini</span></div><div class="continue-row">${cont}</div></section>` : '')
  + courses.map(course => {
    const done = course.lessons.filter(item => lessonComplete(item.id)).length;
    const next = course.lessons.find(item => !lessonComplete(item.id)) || course.lessons[0];
    const first = course.lessons[0];
    const all = done === course.lessons.length;
    const started = done > 0 || course.lessons.some(item => pos[item.id] && pos[item.id].t > 3);
    return `<article class="course-card ${all ? 'is-done' : ''}">
      <a class="course-cover" href="#v=${encodeURIComponent(next.id)}" aria-label="Buka kursus ${esc(course.name)}"><img class="course-thumb" src="${videoThumb(first)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"><span class="course-cover-label">${course.lessons.length} pelajaran</span>${all ? '<span class="course-stamp">TUNTAS</span>' : ''}${all || started ? kentung(all ? 'cool' : 'run', 86, 'course-kentung') : mapelArt(course.name, 96, 'course-kentung')}</a>
      <div class="course-details"><h2>${esc(course.name)}</h2><p>${all ? 'Semua pelajaran selesai' : `${done} dari ${course.lessons.length} pelajaran selesai`}</p><progress value="${done}" max="${course.lessons.length}" aria-label="Progres ${esc(course.name)}"></progress><a class="btn ${all ? '' : 'primary'}" href="#v=${encodeURIComponent(next.id)}">${all ? 'Pelajari kembali' : started ? 'Lanjutkan belajar' : 'Mulai belajar'}</a></div>
    </article>`;
  }).join('');
}

function videoSrcBadge(v) {
  if (isYoutube(v)) return '<span class="video-src yt">YouTube</span>';
  if (!SERVER) return '<span class="video-src drive">Drive</span>';
  const p = procLabel(v);
  if (p) return `<span class="video-src ${v.status === 'failed' ? 'failed' : 'proc'}">${p}</span>`;
  const h = Math.min(v.width || 0, v.height || 0);
  return h >= 720 ? `<span class="video-src drive">${h >= 1080 ? '1080p' : '720p'} HD</span>` : '';
}

// ——— Upload lewat Google Drive (mode Drive, server v3) ———
let driveRootId = null, syncing = false;
function renderDriveBox() {
  const box = document.getElementById('driveBox');
  if (!box) return;
  const show = !SERVER && currentView === 'upload' && serverVersion >= 3 && !!driveRootId;
  box.hidden = !show;
  if (!show) return;
  const cur = currentFolderId() ? allItems.find(i => i.id === currentFolderId()) : null;
  const id = (cur && cur.drive_id) || driveRootId;
  const btn = document.getElementById('driveOpenBtn');
  btn.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(id);
  btn.textContent = 'Buka folder “' + (cur ? cur.name : 'Materi AKPOL') + '” di Google Drive ↗';
}
async function syncFromDrive(manual) {
  if (SERVER || syncing) return;
  syncing = true;
  const btn = document.getElementById('driveSyncBtn');
  if (manual && btn) { btn.disabled = true; btn.textContent = '⏳ Memeriksa Google Drive...'; }
  try {
    const r = await apiPost('syncDrive', { force: !!manual });
    if (r.added > 0 || manual) {
      allItems = await dbSelect();
      renderBreadcrumb(); renderStats(); renderFiles();
    }
    if (r.added > 0) toast(r.added + ' file baru dari Google Drive ditambahkan');
    else if (manual) toast('Tidak ada file baru di Google Drive');
    if (r.partial) toast('Masih ada file lain — klik "Ambil file baru dari Drive" lagi');
  } catch (e) {
    if (manual) toast('Gagal memeriksa Google Drive: ' + e.message, 'error');
  } finally {
    syncing = false;
    if (btn) { btn.disabled = false; btn.textContent = '🔄 Ambil file baru dari Drive'; }
  }
}

// ——— Baris daftar (folder / file) ———
const ROW_ICON = {
  newTab: '<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 5h6v6M19 5l-9 9M19 13v6H5V5h6"/></svg>',
  download: '<svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><polyline points="7 11 12 16 17 11"/><path d="M5 20h14"/></svg>',
  retry: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><polyline points="21 4 21 10 15 10"/><path d="M19.5 14a8 8 0 1 1-1.9-8.3L21 10"/></svg>',
  rename: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17z"/><line x1="13.5" y1="8" x2="16.5" y2="11"/></svg>',
  move: '<svg width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><line x1="9" y1="13" x2="15" y2="13"/><polyline points="12.5 10.5 15 13 12.5 15.5"/></svg>',
  del: '<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><polyline points="4 7 20 7"/><path d="M18 7l-1 13H7L6 7"/><path d="M10 11v5"/><path d="M14 11v5"/><path d="M9 7V4h6v3"/></svg>',
  chevron: '<svg class="row-chevron" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 5 16 12 9 19"/></svg>',
};
// manage = halaman Upload (admin: ganti nama, pindah, hapus, seret); showPath = tampilkan lokasi folder
function rowHtml(item, { manage = false, showPath = false, childCounts, paths } = {}) {
  const type = getFileType(item);
  const isVid = type === 'vid';
  const proc = procLabel(item);
  const drag = manage && canEdit();
  const meta = [];
  if (showPath) {
    if (!paths.has(item.folder_id)) paths.set(item.folder_id, folderPathName(item.folder_id));
    meta.push(esc(paths.get(item.folder_id)));
  }
  if (item.is_folder) { const n = childCounts?.get(item.id) ?? 0; meta.push(n ? n + ' item' : 'Kosong'); }
  else {
    if (isYoutube(item)) meta.push('YouTube');
    if (isVid && item.duration) meta.push(fmtTime(item.duration));
    if (item.size) meta.push(fmtSize(item.size));
    meta.push(fmtAgo(item.created_at));
    if (/^(pdf|office)$/.test(getFileType(item))) { const pr = pdfProgress(item.id); if (pr) meta.push(pr >= 95 ? '✅ selesai dibaca' : `📖 ${pr}% dibaca`); }
  }
  const icon = isVid
    ? `<span class="file-icon vid thumb"><img src="${videoThumb(item,160)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('thumb');this.parentNode.textContent='${isYoutube(item) ? '▶' : 'VID'}'"></span>`
    : `<span class="file-icon ${getIconClass(item)}">${getIconLabel(item)}</span>`;
  const id = item.id;
  const btn = (key, title, onclick, cls = '') => `<button type="button" class="icon-btn ${cls}" title="${title}" aria-label="${title} ${esc(item.name)}" onclick="${onclick}">${ROW_ICON[key]}</button>`;
  const acts = [];
  const newTabUrl = fileNewTabUrl(item, type);
  if (newTabUrl) acts.push(`<a class="icon-btn" href="${esc(newTabUrl)}" target="_blank" rel="noopener noreferrer" title="Buka di tab baru" aria-label="Buka di tab baru ${esc(item.name)}">${ROW_ICON.newTab}</a>`);
  if (!item.is_folder && !isYoutube(item)) acts.push(btn('download', 'Download', `downloadItem('${id}')`));
  if (manage) {
    if (SERVER && item.status === 'failed') acts.push(btn('retry', 'Proses ulang', `retryItem('${id}')`, 'admin-only'));
    if (SERVER) acts.push(btn('rename', 'Ganti nama', `showRenameModal('${id}')`, 'admin-only'));
    acts.push(btn('move', 'Pindahkan', `showMoveModal('${id}')`, 'admin-only'));
    acts.push(btn('del', 'Hapus', `deleteItem('${id}')`, 'del admin-only'));
  }
  return `<div class="file-item ${item.is_folder ? 'is-folder' : ''}"
      draggable="${drag}"
      data-id="${id}"
      data-is-folder="${item.is_folder}"
      ${drag ? `ondragstart="onItemDragStart(event,'${id}')" ondragend="onItemDragEnd(event)"` : ''}
      ${drag && item.is_folder ? `ondragover="onFolderDragOver(event,'${id}')" ondragleave="onFolderDragLeave(event)" ondrop="onFolderDrop(event,'${id}')"` : ''}>
      <div class="row-main" role="button" tabindex="0" onclick="${item.is_folder ? `openFolder('${id}')` : `openViewer('${id}')`}" onkeydown="rowKey(event)">
        ${icon}
        <span class="row-text">
          <span class="file-name ${item.is_folder ? 'folder-name' : ''}">${esc(item.name)}</span>
          <span class="file-meta">${meta.join(' · ')}</span>
          ${proc ? `<span class="proc-badge ${item.status==='failed'?'failed':''}" title="${esc(item.error||'')}">${item.status==='failed'?'⚠️':'⏳'} ${proc}</span>` : ''}
          ${manage && item.status === 'failed' && item.error ? `<span class="proc-error admin-only">Alasan: ${esc(item.error)}</span>` : ''}
        </span>
        ${!item.is_folder && isNew(item) ? '<span class="new-chip">BARU</span>' : ''}
        ${item.is_folder ? ROW_ICON.chevron : ''}
      </div>
      ${acts.length ? `<div class="file-actions">${acts.join('')}</div>` : ''}
    </div>`;
}

// Baris adalah div role="button" (bukan <button>) supaya tetap bisa diseret di Firefox; Enter/Spasi membukanya
function rowKey(e) {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  e.currentTarget.click();
}

// ——— Jadwal ujian (server sendiri; admin mengatur, semua orang melihat) ———
// Jadwal dari Bagjarlat (Semarang, 12 November 2026). Ubah daftar ini untuk jadwal baru.
// mapel = nama folder mapel (huruf besar/kecil tidak masalah); kosongkan jika tidak ada foldernya.
const EXAM_LIST = [
  { date: '2026-12-07', time: '07.30–09.00', title: 'FT Reserse',               mapel: 'Reserse',                 dosen: 'KOMBES POL. Slamet Loesiono, S.I.K., M.H.' },
  { date: '2026-12-07', time: '10.00–11.30', title: 'Administrasi Kepolisian',  mapel: 'Administrasi Kepolisian', dosen: 'KOMBES POL. Guntur Agung S., S.I.K., M.Si' },
  { date: '2026-12-08', time: '07.30–09.00', title: 'FT Sabhara',               mapel: 'Sabhara',                 dosen: 'KOMBES POL. Andreas Heri Susi Darto, S.I.K.' },
  { date: '2026-12-08', time: '10.00–11.30', title: 'IELTS',                    mapel: 'IELTS',                   dosen: 'KOMPOL. Abror Alkindi, S.Pd., M.Si' },
  { date: '2026-12-09', time: '07.30–09.00', title: 'FT Lantas',                mapel: 'Lantas',                  dosen: 'KOMBES POL. Harri Sindu N., S.H., M.M.' },
  { date: '2026-12-09', time: '10.00–11.30', title: 'TIK',                      mapel: 'TIK',                     dosen: 'Iwan Nur Adi, M.Kom., CHFI, CEH' },
  { date: '2026-12-10', time: '07.30–09.00', title: 'FT Binmas',                mapel: 'Binmas',                  dosen: 'KOMBES POL. Edhi Cahyono, S.I.K.' },
  { date: '2026-12-10', time: '10.00–11.30', title: 'FT Polair',                mapel: 'Polair',                  dosen: 'KOMBES POL. Andreas Heri Susi Darto, S.I.K.' },
  { date: '2026-12-11', time: '07.30–09.00', title: 'Manajemen Bin Polri',      mapel: 'Manajemen Bin Polri',     dosen: 'BRIGJEN POL. Eko Suprihanto, S.H., S.I.K., M.H.' },
  { date: '2026-12-11', time: '10.00–11.00', title: 'Karakter Kebhayangkaraan', mapel: 'KB',                      dosen: 'AKBP. Firdaus Yudhatama, S.H., S.I.K., M.Si' },
  { date: '2026-12-14', time: '07.30–09.00', title: 'FT Intelkam',              mapel: 'Intel',                   dosen: 'KOMBES POL. Wahyu Purwidiarso, S.H., S.I.K., M.H.' },
];
const examsSupported = true;
let examsExpanded = false;
// folder mapel dicocokkan dengan nama setiap kali daftar materi dimuat
let allExams = [];
function linkExams() {
  const roots = allItems.filter(i => i.is_folder && !i.folder_id);
  allExams = EXAM_LIST.map((e, n) => {
    const f = e.mapel && roots.find(r => r.name.trim().toLowerCase() === e.mapel.toLowerCase());
    return { ...e, id: 'x' + n, folder_id: f ? f.id : null, place: '', note: e.dosen };
  });
}
function examDay(e) { const [y, m, d] = e.date.split('-').map(Number); return new Date(y, m - 1, d); }
function examDaysLeft(e) { return Math.round((examDay(e) - new Date().setHours(0, 0, 0, 0)) / DAY); }
// Ujian yang belum lewat (hari ini masih tampil), urut paling dekat
function upcomingExams(folderIds) {
  return allExams.filter(e => examDaysLeft(e) >= 0 && (!folderIds || folderIds.includes(e.folder_id)))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99').localeCompare(b.time || '99') || natCmp(a.title, b.title));
}
function examCountdown(days) { return days === 0 ? 'Hari ini' : days === 1 ? 'Besok' : days + ' hari lagi'; }
function examMapel(e) { const f = e.folder_id && allItems.find(i => i.id === e.folder_id); return f ? f.name : (e.mapel || 'Umum'); }
function examWhen(e) {
  const day = examDay(e).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });
  return [day, e.time, e.place].filter(Boolean).map(esc).join(' · ');
}
// Folder mapel untuk kartu ujian: yang dipilih admin, atau dicari dari nama ujian ("FT Binmas" → folder Binmas)
function examFolderId(e) {
  if (e.folder_id && allItems.some(i => i.id === e.folder_id)) return e.folder_id;
  const tops = allItems.filter(i => i.is_folder && !i.folder_id);
  const norm = t => String(t || '').toLowerCase().replace(/\bft\b/g, 'fungsi teknis').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const t = norm(e.title);
  const same = tops.find(f => norm(f.name) === t) || tops.find(f => norm(f.name).includes(t) || t.includes(norm(f.name)));
  if (same) return same.id;
  const badge = mapelBadge(e.title);
  const byBadge = badge ? tops.filter(f => mapelBadge(f.name) === badge) : [];
  return byBadge.length === 1 ? byBadge[0].id : '';
}
function examCard(e) {
  const days = examDaysLeft(e);
  const d = examDay(e);
  const fid = examFolderId(e);
  const tag = fid ? 'a' : 'div';
  const link = !fid ? '' : currentView === 'files' ? ` href="${esc(folderUrl(fid))}" onclick="return openFolderLink(event,'${fid}')"`
    : ` href="?page=materi&amp;f=${encodeURIComponent(fid)}"`; // dari portal: pindah halaman
  return `<${tag} class="exam-item ${days === 0 ? 'today' : days <= 3 ? 'soon' : ''}"${link}>
    <span class="exam-date"><b>${d.getDate()}</b><span>${d.toLocaleDateString('id-ID', { month: 'short' }).replace('.', '')}</span></span>
    <span class="exam-text"><b>${esc(e.title)}</b><small>${esc(d.toLocaleDateString('id-ID', { weekday: 'long' }))} · ${esc(e.time)}</small><span class="exam-count">${examCountdown(days)}</span></span>
  </${tag}>`;
}
function renderExams() {
  const sec = document.getElementById('examSection');
  const list = upcomingExams();
  // pengingat ujian terdekat di banner atas, terlihat begitu halaman dibuka
  const hero = document.getElementById('heroExam');
  hero.hidden = !list.length;
  if (list.length) {
    const e = list[0], days = examDaysLeft(e);
    hero.className = 'hero-exam' + (days === 0 ? ' today' : days <= 3 ? ' soon' : '');
    hero.innerHTML = `<span class="he-label">Ujian terdekat</span><b>${esc(e.title)} · ${esc(e.time)}</b><span class="he-count">${examCountdown(days)}</span>${list.length > 1 ? `<span class="he-more">+${list.length - 1} lagi</span>` : ''}`;
  }
  sec.hidden = !list.length;
  if (sec.hidden) return;
  const shown = list; // satu baris yang bisa digeser ke samping, jadi tidak memanjang ke bawah
  document.getElementById('examRow').innerHTML = shown.map(examCard).join('');
}
// Di dalam folder mapel: ujian mapel itu tampil di atas daftar materi
function renderFolderExams() {
  linkExams();
  const el = document.getElementById('folderExams');
  const list = examsSupported && currentPath.length && !searchQuery() ? upcomingExams(currentPath.map(p => p.id)) : [];
  el.hidden = !list.length;
  el.innerHTML = list.map(e => {
    const days = examDaysLeft(e);
    return `<div class="exam-line ${days === 0 ? 'today' : days <= 3 ? 'soon' : ''}"><span class="exam-count">${examCountdown(days)}</span><b>${esc(e.title)}</b><span>${examWhen(e)}</span>${e.dosen ? `<span class="exam-dosen">${esc(e.dosen)}</span>` : ''}</div>`;
  }).join('');
}
// ——— Sub-web Tugas: data dipakai portal, beranda Bahan Pelajaran, folder mapel dan halaman Tugas ———
// published: sub-web Tugas sudah diterbitkan admin. Selama belum, taruna tidak melihat apa pun (server pun tidak mengirim datanya).
const TUGAS = { list: [], done: new Set(), loaded: false, published: false, publishedAt: null, publishedBy: null };
async function tugasLoad(mark = false) {
  if (!SERVER) return;
  const r = await apiPost('tugasList', { visitor: VISITOR, mark });
  TUGAS.list = r.tugas; TUGAS.done = new Set(r.done); TUGAS.loaded = true;
  TUGAS.published = !!r.published; TUGAS.publishedAt = r.publishedAt || null; TUGAS.publishedBy = r.publishedBy || null;
  tugasBadge();
  subwebLinks();
}
// Link "Tugas" di bilah sub-web dan tab bawah: hanya tampil bila sudah diterbitkan, atau untuk admin
function subwebLinks() {
  const show = TUGAS.published || (SERVER && isAdmin);
  document.querySelectorAll('a[data-sub="tugas"]').forEach(a => { a.hidden = !show; }); // hanya link (body juga memakai data-sub)
  document.querySelectorAll('a[data-sub="apel"]').forEach(a => { a.hidden = !(SERVER && isAdmin); }); // Rekap Apel: khusus admin
}
// Tenggat dihitung dalam WIB; tanpa jam = sampai akhir hari itu
function tugasDueAt(t) { return t.due ? new Date(`${t.due}T${t.dueTime || '23:59'}:00+07:00`) : null; }
function tugasDays(t) { // hari kalender (WIB) sampai tenggat: 0 = hari ini, negatif = sudah lewat
  if (!t.due) return null;
  const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  return Math.round((Date.parse(t.due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY);
}
function tugasState(t) {
  if (t.closed) return { key: 'closed', label: 'Ditutup' };
  const at = tugasDueAt(t);
  if (!at) return { key: 'nodue', label: 'Tenggat menyusul' };
  if (at < Date.now()) return { key: 'late', label: 'Lewat tenggat' };
  const d = tugasDays(t);
  return d === 0 ? { key: 'today', label: 'Hari ini' } : d === 1 ? { key: 'soon', label: 'Besok' } : { key: d <= 3 ? 'soon' : 'open', label: d + ' hari lagi' };
}
const tugasIsActive = t => !t.closed && (!t.due || tugasDueAt(t) >= Date.now());
function sameMapel(a, b) { const ka = mapelBadge(a), kb = mapelBadge(b); return ka && kb ? ka === kb : String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
// Tugas yang belum lewat tenggat, urut tenggat terdekat (yang tenggatnya menyusul di akhir)
function tugasActive(mapelName) {
  return TUGAS.list.filter(t => tugasIsActive(t) && (!mapelName || sameMapel(t.mapel, mapelName)))
    .sort((a, b) => (a.due ? tugasDueAt(a).getTime() : Infinity) - (b.due ? tugasDueAt(b).getTime() : Infinity) || natCmp(a.title, b.title));
}
function tugasDate(ymd) { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); }
function tugasBadge() { // jumlah tugas aktif yang belum ditandai selesai di perangkat ini
  const n = tugasActive().filter(t => !TUGAS.done.has(t.id)).length;
  const el = document.getElementById('subwebTugasCount');
  el.hidden = !n; el.textContent = n > 99 ? '99+' : n;
}
function tugasMini(t) {
  const st = tugasState(t), done = TUGAS.done.has(t.id), d = t.due ? tugasDate(t.due) : null;
  return `<a class="exam-item tugas-mini ${st.key === 'today' ? 'today' : st.key === 'soon' ? 'soon' : ''}${done ? ' done' : ''}" href="?page=tugas#t=${encodeURIComponent(t.id)}">
    <span class="exam-date">${d ? `<b>${d.getDate()}</b><span>${d.toLocaleDateString('id-ID', { month: 'short' }).replace('.', '')}</span>` : '<b>?</b><span>tgl</span>'}</span>
    <span class="exam-text"><b>${esc(t.title)}</b><small>${esc(t.mapel)}${t.dueTime ? ' · ' + esc(t.dueTime.replace(':', '.')) : ''}</small><span class="exam-count">${done ? '✔ Sudah kukerjakan' : esc(st.label)}</span></span>
  </a>`;
}
// Beranda Bahan Pelajaran: tugas aktif, satu baris yang bisa digeser
function renderTugasHome() {
  const sec = document.getElementById('tugasHomeSection');
  const list = SERVER && TUGAS.loaded ? tugasActive() : [];
  sec.hidden = !list.length;
  if (list.length) document.getElementById('tugasHomeRow').innerHTML = list.slice(0, 12).map(tugasMini).join('');
}
// Di dalam folder mapel: tugas aktif mapel itu tampil di atas daftar materi
function renderFolderTugas() {
  const el = document.getElementById('folderTugas');
  const list = SERVER && TUGAS.loaded && currentView === 'files' && currentPath.length && !searchQuery() ? tugasActive(currentPath[0].name) : [];
  el.hidden = !list.length;
  el.innerHTML = list.map(t => {
    const st = tugasState(t), done = TUGAS.done.has(t.id);
    const when = t.due ? 'Tenggat ' + tugasDate(t.due).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' }) + (t.dueTime ? ' · ' + t.dueTime.replace(':', '.') + ' WIB' : '') : 'Tenggat menyusul';
    return `<a class="exam-line tugas-line ${st.key === 'today' ? 'today' : st.key === 'soon' ? 'soon' : ''}" href="?page=tugas#t=${encodeURIComponent(t.id)}"><span class="exam-count">${done ? '✔ Sudah' : esc(st.label)}</span><b>📝 Tugas: ${esc(t.title)}</b><span>${esc(when)}</span><span class="exam-dosen">Lihat instruksi →</span></a>`;
  }).join('');
}

// ——— Portal (manggalasatya60.com): pintu ke tiap sub-web, plus tugas dan ujian terdekat ———
let portalFileCount = null;
function renderPortal() {
  const mapel = allItems.filter(i => i.is_folder && !i.folder_id).length, files = portalFileCount ?? allItems.filter(i => !i.is_folder).length;
  const act = tugasActive(), mine = act.filter(t => !TUGAS.done.has(t.id));
  linkExams();
  const exams = upcomingExams();
  const tugasNote = !TUGAS.loaded ? 'Daftar tugas tiap mapel' : !act.length ? 'Tidak ada tugas aktif saat ini'
    : `${act.length} tugas aktif${mine.length !== act.length ? ` · ${mine.length} belum kamu kerjakan` : ''}${act[0].due ? ' · terdekat: ' + tugasState(act[0]).label.toLowerCase() : ''}`;
  document.getElementById('portalView').innerHTML = `
    <div class="portal-grid">
      <a class="portal-card" href="?page=materi">
        ${kentung('study', 132, 'portal-art')}
        <span class="portal-kicker">SUB-WEB</span><b>Bahan Pelajaran</b>
        <span class="portal-desc">Materi dosen, tentir, dan video pembelajaran, rapi per mapel.</span>
        <small>${loaded ? `${mapel} mapel · ${files} file` : 'Materi dan video tiap mapel'}</small>
        <span class="portal-go">Buka Bahan Pelajaran →</span>
      </a>
      ${TUGAS.published || isAdmin ? `<a class="portal-card tugas${mine.length ? ' has-due' : ''}" href="?page=tugas">
        ${kentung('point', 122, 'portal-art')}
        <span class="portal-kicker">SUB-WEB</span><b>Tugas</b>
        <span class="portal-desc">Daftar tugas tiap mapel, instruksi, dan tenggatnya. Dicatat Tim Akademik supaya tidak ada yang ketinggalan.</span>
        <small>${TUGAS.published ? esc(tugasNote) : '🔒 Belum diterbitkan · hanya admin yang bisa membuka'}</small>
        <span class="portal-go">${TUGAS.published ? 'Buka Tugas →' : 'Siapkan tugas →'}</span>
      </a>` : `<div class="portal-card tugas closed" aria-disabled="true">
        ${kentung('sleep', 122, 'portal-art')}
        <span class="portal-kicker">SUB-WEB</span><b>Tugas</b>
        <span class="portal-desc">Daftar tugas tiap mapel dan tenggatnya.</span>
        <small>${TUGAS.loaded ? '🔒 Belum dibuka' : 'Memuat status tugas…'}</small>
        <span class="portal-go">${TUGAS.loaded ? 'Sedang disiapkan Tim Akademik' : ''}</span>
      </div>`}
    </div>
    ${act.length ? `<section class="home-section"><div class="sec-head"><h2>Tugas terdekat</h2><a class="sec-link" href="?page=tugas">Lihat semua tugas →</a></div><div class="exam-row">${act.slice(0, 12).map(tugasMini).join('')}</div></section>` : ''}
    ${exams.length ? `<section class="home-section"><div class="sec-head"><h2>Jadwal ujian</h2><span class="sec-note">Mid Semester IV</span></div><div class="exam-row">${exams.map(examCard).join('')}</div></section>` : ''}`;
}
// Portal & Tugas: muat data (daftar materi hanya untuk angka di portal dan nama mapel di form tugas)
async function loadSubweb() {
  if (currentView === 'portal') {
    renderPortal();
    document.body.classList.remove('is-loading');
    const summary = apiCall(fetch(API_URL + '?action=list&summary=portal', { cache: 'no-cache' })).then(data => {
      allItems = data.items;
      portalFileCount = data.fileCount;
      setAdmin(!!data.admin, data.user);
      loaded = true;
      renderPortal();
    });
    await Promise.allSettled([summary, subwebRefresh(true)]);
    return;
  }
  try { allItems = await dbSelect(); } catch (e) { /* portal tetap tampil tanpa angka materi */ }
  loaded = true;
  await subwebRefresh(true);
  document.body.classList.remove('is-loading');
}
async function subwebRefresh(first = false) {
  if (currentView === 'portal') {
    try { await tugasLoad(); } catch (e) { /* kartu tetap tampil */ }
    renderPortal();
    return;
  }
  const el = document.getElementById('tugasView');
  if (first) el.innerHTML = stateCard('run', 'Sebentar, daftar tugas diambilkan…', '', '', 'is-busy');
  try {
    await tugasLoad(!isAdmin);
    if (!TUGAS.published && !isAdmin) { // belum diterbitkan: taruna hanya melihat keterangan ini
      el.innerHTML = stateCard('sleep', 'Sub-web Tugas belum dibuka', 'Tim Akademik masih menyiapkannya. Sementara itu, materi tetap ada di Bahan Pelajaran.',
        '<a class="btn primary" href="?page=materi">Buka Bahan Pelajaran</a> <button class="btn" type="button" onclick="showLoginModal()">Masuk admin</button>');
      return;
    }
    const mod = await import(new URL('assets/tugas.mjs?v=2', location.href).href);
    mod.renderTugasPage(el, {
      esc, apiPost, toast, kentung, stateCard, askConfirm, openModal, hideModal, TUGAS, tugasLoad, tugasState, tugasDueAt, tugasDays, tugasIsActive, tugasDate, sameMapel, natCmp,
      isAdmin: () => isAdmin, visitor: VISITOR, siteUrl: ON_CAMPUS ? SITE_URL : location.origin + location.pathname,
      mapelNames: () => { const m = allItems.filter(i => i.is_folder && !i.folder_id).map(i => i.name).sort(natCmp); return m.length ? m : [...new Set(EXAM_LIST.map(e => e.mapel))]; },
      dosenFor: name => (EXAM_LIST.find(e => sameMapel(e.mapel, name)) || {}).dosen || '',
    });
  } catch (e) {
    el.innerHTML = stateCard('cry', 'Daftar tugas gagal dimuat', esc(e.message), '<button class="btn primary" onclick="subwebRefresh(true)">Coba lagi</button>');
  }
}

// ——— Beranda Materi: lanjutkan belajar, kartu mapel, materi terbaru ———
function renderHome() {
  const roots = allItems.filter(i => !i.folder_id);
  const mapel = roots.filter(i => i.is_folder).sort((a, b) => natCmp(a.name, b.name));
  const loose = sortList(roots.filter(i => !i.is_folder));
  const kids = new Map();
  for (const i of allItems) { const k = i.folder_id || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(i); }
  const tally = id => {
    let v = 0, d = 0, fresh = false;
    const walk = (fid, depth) => { for (const c of kids.get(fid) || []) { if (c.is_folder) { if (depth < 20) walk(c.id, depth + 1); } else { getFileType(c) === 'vid' ? v++ : d++; if (isNew(c)) fresh = true; } } };
    walk(id, 0);
    return { v, d, fresh };
  };
  linkExams();
  renderExams();
  renderTugasHome();
  const cont = continueCards();
  document.getElementById('continueSection').hidden = !cont;
  document.getElementById('continueRow').innerHTML = cont;

  const grid = document.getElementById('mapelGrid');
  document.getElementById('mapelCount').textContent = mapel.length ? mapel.length + ' mapel' : '';
  if (!allItems.length) {
    grid.innerHTML = stateCard('salute', 'Perpustakaan masih kosong', canEdit() ? 'Mulai dengan membuat folder mapel, lalu upload materinya.' : 'Admin belum menambahkan materi. Cek lagi nanti, ya.', canEdit() ? '<a class="btn primary" href="?page=upload">Upload materi pertama</a>' : '', 'in-grid');
  } else {
    grid.innerHTML = mapel.map((m, i) => {
      const t = tally(m.id);
      const meta = [t.v ? t.v + ' video' : '', t.d ? t.d + ' dokumen' : ''].filter(Boolean).join(' · ') || 'Belum ada isi';
      const ex = upcomingExams([m.id])[0];
      const exDays = ex ? examDaysLeft(ex) : 99;
      return `<a class="mapel-card tint-${i % 6}" href="${esc(folderUrl(m.id))}" onclick="return openFolderLink(event,'${m.id}')">
        ${mapelArt(m.name, 118, 'mapel-kentung')}
        ${exDays <= 14 ? `<span class="exam-chip ${exDays <= 3 ? 'soon' : ''}">Ujian ${examCountdown(exDays).toLowerCase()}</span>` : t.fresh ? '<span class="new-chip">BARU</span>' : ''}
        <span class="mapel-name">${esc(m.name)}</span>
        <span class="mapel-meta">${meta}</span>
        ${mapelPJ(m.name).length ? `<span class="mapel-pj" title="Penanggung jawab materi">👤 ${esc(mapelPJ(m.name).map(p => p.name).join(', '))}</span>` : ''}
      </a>`;
    }).join('');
  }
  document.getElementById('mapelSection').hidden = !!allItems.length && !mapel.length;

  document.getElementById('looseSection').hidden = !loose.length;
  document.getElementById('looseList').innerHTML = loose.map(i => rowHtml(i)).join('');

  const recent = allItems.filter(i => !i.is_folder && i.folder_id && Date.now() - new Date(i.created_at).getTime() < 14 * DAY)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 5);
  document.getElementById('recentSection').hidden = !recent.length;
  const recentOptions = { showPath: true, paths: new Map() };
  document.getElementById('recentList').innerHTML = recent.map(i => rowHtml(i, recentOptions)).join('');
}

function renderFiles() {
  renderDriveBox();
  const q = searchQuery();
  const atHome = currentView === 'files' && !currentPath.length && !q;
  document.body.classList.toggle('at-home', atHome);
  document.getElementById('homeView').hidden = !atHome;
  document.getElementById('listView').hidden = currentView === 'videos' || atHome;
  if (currentView === 'videos') return renderVideos();
  if (atHome) return renderHome();
  renderFolderHead();

  const body = document.getElementById('fileListBody');
  const manage = isManageView();
  const dtp = document.getElementById('dropToParent');
  if (manage && !canEdit()) { // halaman Upload dibuka tanpa masuk admin
    document.getElementById('dragHint').style.display = 'none';
    dtp.classList.remove('visible');
    body.innerHTML = stateCard('salute', 'Halaman ini khusus admin', ADMIN_SPACE ? 'Materi Admin hanya bisa dilihat dan dibuka oleh admin yang sudah masuk.' : 'Masuk dulu untuk upload, memindahkan, atau menghapus materi.', '<button class="btn primary" onclick="showLoginModal()">Masuk admin</button> <a class="btn" href="./">Lihat materi</a>');
    return;
  }
  const items = getVisible();

  // Tampilkan hint dan drop-to-parent jika ada folder di atasnya
  const hasFolder = items.some(i => i.is_folder);
  document.getElementById('dragHint').style.display = manage && hasFolder && canEdit() && !q ? 'flex' : 'none';
  dtp.classList.toggle('visible', manage && currentPath.length > 0 && !q);

  if (!items.length) {
    const typed = document.getElementById('searchInput').value.trim();
    const cur = currentPath[currentPath.length - 1];
    body.innerHTML = q
      ? stateCard('think', `Tidak ketemu “${esc(typed)}”`, 'Coba kata lain, atau periksa ejaannya.', '<button class="btn" onclick="clearSearch()">Hapus pencarian</button>')
      : stateCard('yawn', cur ? 'Folder ini masih kosong' : 'Belum ada materi',
          manage ? 'Seret file ke kotak upload di atas untuk mengisinya.' : 'Belum ada materi di sini. Cek lagi nanti, ya.',
          !manage && canEdit() ? `<a class="btn primary" href="?page=upload${cur ? '&f=' + encodeURIComponent(cur.id) : ''}">Upload ke folder ini</a>` : '');
    return;
  }
  const childCounts = new Map();
  if (hasFolder) {
    for (const item of allItems) childCounts.set(item.folder_id, (childCounts.get(item.folder_id) || 0) + 1);
  }
  const options = { manage, showPath: !!q, childCounts, paths: new Map() };
  body.innerHTML = items.map(item => rowHtml(item, options)).join('');
}

function showVideoModal() {
  document.getElementById('ytUrlInput').value = '';
  document.getElementById('ytTitleInput').value = '';
  const where = currentView === 'videos' ? ROOT_NAME : folderPathName(currentFolderId());
  document.getElementById('videoModalFolder').textContent = 'Disimpan di: ' + where;
  openModal('videoModal', document.querySelector('#videoModal .btn.gold'));
}

async function addYoutube() {
  const link = document.getElementById('ytUrlInput').value;
  const id = parseYoutube(link);
  if (!id) { toast('Link YouTube tidak valid', 'error'); return; }
  let name = document.getElementById('ytTitleInput').value.trim();
  if (!name) {
    // Ambil judul asli dari YouTube (oEmbed); kalau gagal pakai judul default
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v='+id)}`);
      if (r.ok) name = (await r.json()).title || '';
    } catch (e) { /* abaikan */ }
  }
  try {
    const folder_id = currentView === 'videos' ? null : currentFolderId();
    const { item } = await apiPost('addLink', { url: 'https://www.youtube.com/watch?v=' + id, name: name || 'Video YouTube', folder_id, private: ADMIN_SPACE });
    allItems.unshift(item);
    hideModal('videoModal');
    renderStats(); renderFiles();
    toast('Video "' + item.name + '" ditambahkan');
  } catch (e) {
    const old = /Aksi tidak dikenal/.test(e.message);
    toast(old ? 'Server perlu diperbarui: deploy ulang Apps Script (lihat SETUP.md)' : 'Gagal: ' + e.message, 'error');
  }
}

async function createFolder() {
  const name = document.getElementById('folderNameInput').value.trim();
  if (!name) return;
  try {
    const { item } = await apiPost('createFolder', { name, folder_id: currentFolderId(), private: ADMIN_SPACE });
    allItems.unshift(item);
    hideModal('folderModal');
    renderBreadcrumb(); renderStats(); renderFiles();
    toast('Folder “'+name+'” berhasil dibuat');
  } catch(e) { toast('Gagal: '+e.message,'error'); }
}

// ——— UPLOAD ———
// Alur cepat: (1) video dikompres di browser ke MP4 720p + versi 360p (seperti YouTube),
// (2) file dikirim LANGSUNG dari browser ke Google Drive (tidak lewat Apps Script).
const AAC_ENCODER_URL = 'https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder@1.65.2/dist/bundles/mediabunny-aac-encoder.min.mjs';
const DIRECT_CHUNK = 32 * 1024 * 1024; // kelipatan 256 KB
let serverVersion = 1;   // diisi dari respon "list"
let directUpload = null; // null = belum dicoba, false = diblokir browser → lewat Apps Script
let uploading = false;
let uploadFolderId = null; // folder tujuan upload yang sedang berjalan (file ditaruh di folder Drive yang sama)

const COMPRESS_KEY = SERVER ? 'akpol_compress_srv' : 'akpol_compress';
function compressOn() { return store(COMPRESS_KEY, !SERVER); }
function setCompress(on) { storeSet(COMPRESS_KEY, on); document.querySelectorAll('.compress-chk').forEach(c => c.checked = on); }
function isVideoFile(f) { return /^video\//.test(f.type) || /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i.test(f.name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function handleFiles(fileInput) {
  if (!isManageView()) { toast('Buka halaman Upload untuk menambahkan materi.', 'info'); return; }
  const files = Array.from(fileInput);
  if (!files.length) return;
  if (needAdmin()) return;
  const pw = document.getElementById('progressWrap');
  const pf = document.getElementById('progressFill');
  const pl = document.getElementById('progressLabel');
  pw.style.display = 'block';
  const folderId = currentView === 'videos' ? null : currentFolderId();
  uploadFolderId = folderId;
  const dz = document.getElementById('dropZone');
  const dzWasHidden = dz.style.display === 'none';
  if (dzWasHidden) dz.style.display = '';
  uploading = true;
  dz.classList.add('uploading');
  document.getElementById('dzKentung').innerHTML = kentung('pushup', 124, 'k-pump');

  let done = 0, failed = 0, savedBytes = 0;
  const total = files.length;
  for (let i = 0; i < total; i++) {
    const file = files[i];
    const tag = total > 1 ? ` (${i+1}/${total})` : '';
    const show = (pct, text) => { pf.style.width = Math.round(pct) + '%'; pl.textContent = text; };
    try {
      let main = { blob: file, name: file.name, mime: file.type || 'application/octet-stream' };
      let low = null;

      // 1) Kompres video
      if (isVideoFile(file) && compressOn()) {
        try {
          const out = await compressVideo(file, !SERVER && serverVersion >= 2, (pct, what) => show(pct, `⚡ Mengompres ${what} — ${file.name}${tag} — ${Math.round(pct)}%`));
          if (out) {
            if (out.main) { main = { blob: out.main, name: file.name.replace(/\.[^.]+$/, '') + '.mp4', mime: 'video/mp4' }; savedBytes += Math.max(0, file.size - out.main.size); }
            low = out.low;
          }
        } catch (e) {
          console.warn('Kompres gagal, upload file asli:', e);
          toast('Video tidak bisa dikompres di browser ini — mengupload file asli', 'error');
        }
      }

      // 2) Upload
      const t0 = Date.now();
      const totalBytes = main.blob.size + (low ? low.size : 0);
      const upShow = (sent) => {
        const secs = (Date.now() - t0) / 1000;
        const speed = secs > 1 ? ` · ${(sent / 1048576 / secs).toFixed(1)} MB/s` : '';
        const route = SERVER ? '' : directUpload === false ? ' · via server (lambat)' : directUpload ? ' · langsung ke Drive' : '';
        show(sent / totalBytes * 100, `⬆️ Mengupload ${main.name}${tag} — ${fmtSize(sent)} / ${fmtSize(totalBytes)}${speed}${route}`);
      };
      let item;
      if (SERVER) {
        item = await tusUpload(main.blob, main.name, main.mime, folderId, n => upShow(n),
          () => show(pf.style.width.replace('%', ''), `📶 Koneksi terputus — mencoba melanjutkan ${main.name}${tag}...`));
      }
      const up = SERVER ? { item } : await uploadBlob(main.blob, main.name, main.mime, n => upShow(n));
      item = up.item;
      if (!item) {
        const variants = {};
        if (low) {
          const lowName = main.name.replace(/\.mp4$/i, '') + ' (360p).mp4';
          const upLow = await uploadBlob(low, lowName, 'video/mp4', n => upShow(main.blob.size + n));
          variants['360'] = upLow.drive_id;
        }
        show(100, `Menyimpan ${main.name}...`);
        item = (await apiPost('finishUpload', { drive_id: up.drive_id, name: main.name, mime: main.mime, folder_id: folderId, variants })).item;
      }
      allItems.unshift(item);
      done++;
      renderStats(); renderFiles();
    } catch(e) {
      console.error('Upload error:', e);
      toast('Gagal upload ' + file.name + ': ' + e.message, 'error');
      failed++;
    }
  }

  uploading = false;
  pf.style.width = '100%';
  dz.classList.remove('uploading');
  document.getElementById('dzKentung').innerHTML = kentung(failed && !done ? 'cry' : 'thumbs', 112, 'k-pop');
  setTimeout(() => { if (!uploading) document.getElementById('dzKentung').innerHTML = kentung('laptop', 112); }, 6000);
  setTimeout(() => { pw.style.display = 'none'; pf.style.width = '0%'; if (dzWasHidden && currentView==='videos') dz.style.display = 'none'; }, 600);
  renderBreadcrumb(); renderStats(); renderFiles();

  if (done > 0) toast(done + ' dari ' + total + ' materi berhasil diupload ✓' + (savedBytes > 1048576 ? ` (hemat ${fmtSize(savedBytes)} berkat kompresi)` : ''));
  if (done > 0 && SERVER && allItems.some(i => i.status === 'processing')) { toast('Video sedang diproses server agar lancar diputar. Bisa ditinggal.', 'info'); schedulePoll(); }
  if (failed > 0) toast(failed + ' file gagal diupload', 'error');
}
window.addEventListener('beforeunload', e => { if (uploading) { e.preventDefault(); e.returnValue = ''; } });

// Upload satu file ke Drive. Hasil: { drive_id } (server v2) atau { item } (server lama).
async function uploadBlob(blob, name, mime, onProgress) {
  if (serverVersion >= 2 && directUpload !== false) {
    const { session } = await apiPost('startUpload', { name, mime, size: blob.size, origin: location.origin, folder_id: uploadFolderId });
    try {
      const id = await directPut(session, blob, onProgress);
      directUpload = true;
      return { drive_id: id };
    } catch (e) {
      if (!e.blocked) throw e;
      directUpload = false; // browser tidak diizinkan → pakai jalur Apps Script
      console.warn('Upload langsung ke Drive diblokir, memakai jalur Apps Script:', e);
      toast('Upload langsung ke Google Drive ditolak — memakai jalur server (lebih lambat)', 'error');
    }
  }
  const { session } = await apiPost('startUpload', { name, mime, size: blob.size, folder_id: uploadFolderId });
  let start = 0;
  let nextData = blobToBase64(blob.slice(0, CHUNK));
  do {
    const part = blob.slice(start, start + CHUNK);
    const data = await nextData;
    if (start + part.size < blob.size) nextData = blobToBase64(blob.slice(start + part.size, start + part.size + CHUNK));
    const res = await apiPost('uploadChunk', { session, start, total: blob.size, data, name, mime, folder_id: uploadFolderId, register: serverVersion >= 2 ? false : undefined });
    start += part.size;
    onProgress(start);
    if (res.done) return res.item ? { item: res.item } : { drive_id: res.drive_id };
  } while (start < blob.size);
  throw new Error('Upload tidak selesai');
}

// ——— Upload ke server sendiri (protokol tus): bisa dilanjutkan jika koneksi putus, bahkan setelah halaman dimuat ulang ———
const scriptPromises = {};
function loadScript(src) {
  return scriptPromises[src] || (scriptPromises[src] = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => { delete scriptPromises[src]; reject(new Error('Gagal memuat ' + src)); };
    document.head.appendChild(el);
  }));
}
const TUS_JS = 'vendor/tus-js-client-4.3.1.min.js';
const HLS_JS = 'vendor/hls-1.7.3.light.min.js';
const PDF_JS = 'vendor/pdfjs-6.4.299.min.mjs';
const PDF_WORKER = 'vendor/pdfjs-6.4.299.worker.min.mjs';

async function tusUpload(blob, name, mime, folderId, onProgress, onRetry) {
  await loadScript(TUS_JS);
  return new Promise((resolve, reject) => {
    const up = new tus.Upload(blob, {
      endpoint: new URL('api/upload', location.href).href,
      chunkSize: 50 * 1024 * 1024,
      // terus mencoba ±10 menit jika koneksi putus (mis. Wi-Fi hilang sebentar)
      retryDelays: [0, 1000, 3000, 5000, 10000, 15000, 20000, 30000, 30000, 30000, 60000, 60000, 60000, 60000, 60000, 60000, 60000],
      storeFingerprintForResuming: true,
      removeFingerprintOnSuccess: true,
      metadata: { filename: name, filetype: mime || '', folder_id: folderId || '', ...(ADMIN_SPACE ? { private: '1' } : {}) },
      onProgress: sent => onProgress(sent),
      onShouldRetry: err => {
        const st = err.originalResponse ? err.originalResponse.getStatus() : 0;
        if ([400, 401, 403, 413].includes(st)) return false;
        if (onRetry) onRetry();
        return true;
      },
      onError: err => {
        const res = err.originalResponse;
        const st = res ? res.getStatus() : 0;
        if (st === 401) { setAdmin(false, null); reject(new Error('Sesi admin berakhir — silakan masuk lagi')); }
        else if (st === 413) reject(new Error('File terlalu besar untuk server'));
        else reject(new Error((res && res.getBody() || '').trim() || 'Koneksi terputus saat upload'));
      },
      onSuccess: async () => {
        try { resolve((await apiPost('uploadedItem', { upload_id: up.url })).item); }
        catch (e) { reject(e); }
      },
    });
    // Lanjutkan upload yang sempat terputus (file sama, folder sama)
    up.findPreviousUploads().then(prev => {
      const same = prev.find(p => (p.metadata && p.metadata.folder_id || '') === (folderId || ''));
      if (same) up.resumeFromPreviousUpload(same);
      up.start();
    }, () => up.start());
  });
}

// PUT langsung ke URL sesi resumable Google Drive, per 32 MB, dengan retry otomatis.
async function directPut(session, blob, onProgress) {
  const total = blob.size;
  let start = 0, first = true;
  while (true) {
    const end = Math.min(start + DIRECT_CHUNK, total);
    const range = total === 0 ? 'bytes */0' : `bytes ${start}-${end - 1}/${total}`;
    let x, tries = 0;
    for (;;) {
      try { x = await xhrPut(session, blob.slice(start, end), range, n => onProgress(start + n)); break; }
      catch (e) {
        if (first) { e.blocked = true; throw e; }
        if (++tries > 4) throw new Error('Koneksi terputus saat upload');
        await sleep(1000 * 2 ** tries);
        // tanya Drive sudah sampai mana
        try {
          const q = await xhrPut(session, null, `bytes */${total}`);
          if (q.status === 200 || q.status === 201) return JSON.parse(q.responseText).id;
          const rg = q.getResponseHeader('Range');
          if (q.status === 308) start = rg ? Number(rg.split('-')[1]) + 1 : 0;
        } catch (e2) { /* masih offline, coba lagi */ }
      }
    }
    first = false;
    if (x.status === 308) { const rg = x.getResponseHeader('Range'); start = rg ? Number(rg.split('-')[1]) + 1 : end; continue; }
    if (x.status === 200 || x.status === 201) { onProgress(total); return JSON.parse(x.responseText).id; }
    throw new Error('Upload gagal (HTTP ' + x.status + ')');
  }
}
function xhrPut(url, body, range, onp) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Range', range);
    if (onp) x.upload.onprogress = e => onp(e.loaded);
    x.onload = () => resolve(x);
    x.onerror = x.ontimeout = () => reject(new Error('Koneksi gagal'));
    x.send(body);
  });
}

// ——— Kompresi video di browser (WebCodecs, memakai encoder hardware perangkat) ———
let mbPromise = null;
function loadMediabunny() {
  return mbPromise || (mbPromise = (async () => {
    const M = await import('mediabunny');
    // Sebagian browser (mis. Firefox, Chrome Linux) tidak punya encoder AAC bawaan → pakai encoder WASM
    if (!(await M.canEncodeAudio('aac'))) (await import(AAC_ENCODER_URL)).registerAacEncoder();
    return M;
  })().catch(e => { mbPromise = null; throw e; }));
}

// short = ukuran sisi pendek (720 / 360); video potret diskalakan menurut lebarnya
async function convertTo(M, src, short, portrait, bitrate, audioBitrate, onp) {
  const input = new M.Input({ source: new M.BlobSource(src), formats: M.ALL_FORMATS });
  const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
  const conv = await M.Conversion.init({
    input, output,
    video: { ...(portrait ? { width: short } : { height: short }), codec: 'avc', bitrate, keyFrameInterval: 2, forceTranscode: true },
    audio: { codec: 'aac', bitrate: audioBitrate },
  });
  if (!conv.isValid || conv.discardedTracks.length) throw new Error('Format video tidak didukung untuk kompresi');
  conv.onProgress = p => onp(p);
  await conv.execute();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

// Hasil: { main: Blob|null (720p, null = file asli sudah bagus), low: Blob|null (360p) } atau null (tidak didukung)
async function compressVideo(file, makeLow, onp) {
  if (!('VideoEncoder' in window) || !('VideoDecoder' in window)) return null;
  onp(0, 'video');
  const M = await loadMediabunny();
  if (!(await M.canEncodeVideo('avc'))) return null;
  const probe = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  const vt = await probe.getPrimaryVideoTrack();
  if (!vt) return null;
  const portrait = vt.displayHeight > vt.displayWidth;
  const h = Math.min(vt.displayWidth, vt.displayHeight); // sisi pendek (mis. 1080 untuk video 1080p)
  const dur = await probe.computeDuration();
  if (!dur) return null;
  const srcBps = file.size * 8 / dur;
  const playable = /\.(mp4|m4v|mov)$/i.test(file.name);
  const needMain = h > 760 || srcBps > 2600000 || !playable;
  const needLow = makeLow && h > 420;
  if (!needMain && !needLow) return { main: null, low: null };

  // Batasi agar muat di memori perangkat (HP ~ 400 MB, laptop ~ 800 MB)
  const budget = Math.min(800, (navigator.deviceMemory || 4) * 100) * 1048576;
  const targetH = Math.min(720, h);
  let vbr = Math.round(1800000 * Math.max(0.35, (targetH / 720) ** 2));
  const est = b => dur * (b + 128000) / 8;
  while (est(vbr) > budget && vbr > 700000) vbr = Math.round(vbr * 0.8);
  if (est(vbr) > budget) throw new Error('Video terlalu panjang untuk dikompres di perangkat ini');

  let main = null;
  if (needMain) main = await convertTo(M, file, targetH, portrait, vbr, 128000, p => onp(p * (needLow ? 75 : 100), targetH + 'p'));
  let low = null;
  if (needLow) low = await convertTo(M, main || file, 360, portrait, 550000, 96000, p => onp((needMain ? 75 : 0) + p * (needMain ? 25 : 100), '360p'));
  return { main, low };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

function driveViewUrl(item) { return 'https://drive.google.com/file/d/' + encodeURIComponent(item.drive_id) + '/view'; }
function fileNewTabUrl(item, type) {
  if (item.is_folder) return '';
  if (type === 'vid') {
    return location.pathname + (ADMIN_SPACE ? '?page=admin' : '?page=courses') + '#v=' + encodeURIComponent(item.id);
  }
  if (!hasFile(item)) return '';
  if (!SERVER) return driveViewUrl(item);
  if (type === 'office') return item.preview;
  return ['pdf', 'img', 'aud', 'txt'].includes(type) ? item.src : '';
}
function previewUrl(item) { return `https://drive.google.com/file/d/${item.drive_id}/preview`; }
function downloadUrl(item) { return SERVER ? item.src + '?dl=1' : `https://drive.google.com/uc?export=download&id=${item.drive_id}`; }

// iPad/iPhone: Safari membuka PDF/PowerPoint di tab baru alih-alih menyimpannya (walau server mengirim "attachment").
// Jadi file diambil dulu, lalu diserahkan sebagai unduhan → muncul pertanyaan "Download" dan file masuk ke app Files.
const IOS_DEVICE = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IOS_BLOB_MAX = 300 * 1024 * 1024; // lebih besar dari ini terlalu berat untuk memori iPad: pakai cara biasa
function downloadName(item) {
  const ext = typeof itemExt === 'function' ? itemExt(item) : '';
  return ext && !new RegExp('\\.' + ext + '$', 'i').test(item.name) ? item.name + '.' + ext : item.name;
}
async function downloadItem(id) {
  const item = allItems.find(i=>i.id===id);
  if (!hasFile(item)) return;
  const a = document.createElement('a');
  const name = downloadName(item);
  if (SERVER && IOS_DEVICE && (item.size || 0) <= IOS_BLOB_MAX) {
    toast(`Mengunduh “${name}”…`, 'info');
    try {
      const r = await fetch(downloadUrl(item), { credentials: 'same-origin' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = new Blob([await r.blob()], { type: 'application/octet-stream' }); // bukan PDF/PPT → Safari tidak membuka pratinjau
      const url = URL.createObjectURL(blob);
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    } catch (e) { console.warn('Unduhan iPad gagal, memakai cara biasa', e); }
  }
  a.href = downloadUrl(item); a.download = name;
  if (!SERVER || !IOS_DEVICE) a.target = '_blank';
  a.click();
}

async function deleteItem(id) {
  const item = allItems.find(i=>i.id===id);
  if (!item || needAdmin()) return;
  const n = item.is_folder ? allItems.filter(i=>isDescendant(i.id, id)).length : 0;
  const ok = await askConfirm({
    title: `Hapus “${item.name}”?`,
    text: (n ? `Semua isi folder (${n} item) juga ikut terhapus. ` : '') + (SERVER ? 'Masih bisa dipulihkan admin server selama 30 hari.' : 'File masuk ke Sampah Google Drive selama 30 hari.'),
    ok: 'Ya, hapus', pose: 'please', danger: true,
  });
  if (!ok) return;
  try {
    const { deleted } = await apiPost('delete', { id });
    const gone = new Set(deleted);
    allItems = allItems.filter(i => !gone.has(i.id));
    if (currentPath.some(p => gone.has(p.id))) currentPath = currentPath.slice(0, currentPath.findIndex(p => gone.has(p.id)));
    toast('“'+item.name+'” berhasil dihapus');
  } catch(e) { toast('Gagal hapus: '+e.message,'error'); }
  renderBreadcrumb(); renderStats(); renderFiles();
}

// Pindahkan lewat daftar folder (pengganti seret-lepas, juga untuk HP)
let moveId = null;
function showMoveModal(id) {
  const item = allItems.find(i => i.id === id);
  if (!item || needAdmin()) return;
  moveId = id;
  document.getElementById('moveModalWhat').textContent = `Pilih folder tujuan untuk “${item.name}”.`;
  const rows = [];
  const add = (folder, depth) => {
    const fid = folder ? folder.id : null;
    const here = (item.folder_id || null) === fid;
    rows.push(`<button type="button" class="pick-row" style="--depth:${depth}" ${here ? 'disabled' : ''} onclick="pickMove(${fid ? `'${fid}'` : 'null'})">${FOLDER_SVG}<span>${folder ? esc(folder.name) : ROOT_NAME + ' (paling atas)'}</span>${here ? '<small>lokasi sekarang</small>' : ''}</button>`);
    if (depth > 20) return;
    allItems.filter(i => i.is_folder && (i.folder_id || null) === fid && i.id !== item.id) // folder tidak bisa masuk ke dirinya sendiri
      .sort((a, b) => natCmp(a.name, b.name)).forEach(c => add(c, depth + 1));
  };
  add(null, 0);
  document.getElementById('moveList').innerHTML = rows.join('');
  openModal('moveModal', document.querySelector('#moveList .pick-row:not([disabled])'));
}
async function pickMove(folderId) {
  const id = moveId;
  hideModal('moveModal');
  const target = folderId ? allItems.find(i => i.id === folderId) : null;
  await moveItem(id, folderId, target ? target.name : ROOT_NAME);
}

// Ganti nama (hanya server sendiri)
let renameId = null;
function showRenameModal(id) {
  const item = allItems.find(i => i.id === id);
  if (!item || needAdmin()) return;
  renameId = id;
  const input = document.getElementById('renameInput');
  input.value = item.name;
  document.getElementById('renameHint').textContent = item.is_folder ? '' : 'Akhiran file (mis. .pdf, .mp4) sebaiknya tidak diubah.';
  openModal('renameModal', input);
  const dot = item.is_folder ? -1 : item.name.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : item.name.length); // pilih nama tanpa akhiran file
}
async function submitRename() {
  const item = allItems.find(i => i.id === renameId);
  const name = document.getElementById('renameInput').value.trim();
  if (!item || !name || name === item.name) return hideModal('renameModal');
  try {
    const r = await apiPost('rename', { id: item.id, name });
    Object.assign(item, r.item || { name });
    currentPath = currentPath.map(p => p.id === item.id ? { id: p.id, name: item.name } : p);
    hideModal('renameModal');
    renderBreadcrumb(); renderStats(); renderFiles();
    toast('Nama diganti menjadi “' + item.name + '”');
  } catch (e) { toast('Gagal mengganti nama: ' + e.message, 'error'); }
}

// ——— VIEWER ———
function openViewer(id) {
  const item = allItems.find(i=>i.id===id);
  if (item && getFileType(item) === 'vid') return openWatch(id);
  if (!hasFile(item)) return;
  if (!document.getElementById('viewerOverlay').classList.contains('open')) {
    viewerReturnFocus = document.activeElement;
    viewerPreviousOverflow = document.body.style.overflow;
  }
  viewerCurrentId = id;
  track('open', id);

  const url = previewUrl(item);
  const ft = getFileType(item);
  const ext = itemExt(item);

  // Header
  document.getElementById('viewerTitle').textContent = item.name;
  const badge = document.getElementById('viewerBadge');
  const badgeMap = { img:'vbadge-img', pdf:'vbadge-pdf', vid:'vbadge-vid', aud:'vbadge-aud', office:'vbadge-doc', txt:'vbadge-txt', other:'vbadge-other' };
  const labelMap = { img:'Gambar', pdf:'PDF', vid:'Video', aud:'Audio', office:'Dokumen', txt:'Teks', other:'File' };
  badge.className = 'viewer-type-badge ' + (badgeMap[ft]||'vbadge-other');
  badge.textContent = labelMap[ft] || ext.toUpperCase();

  // Download button
  document.getElementById('viewerDlBtn').onclick = () => downloadItem(id);

  // Show overlay
  document.getElementById('viewerOverlay').classList.add('open');
  document.body.style.overflow = 'hidden';
  document.getElementById('viewerCloseBtn').focus({ preventScroll: true });

  // Render
  const body = document.getElementById('viewerBody');
  body.style.alignItems = 'center';
  body.innerHTML = `<div class="viewer-loading">${kentung('run', 96, 'k-run')}<span>Memuat file…</span></div>`;

  if (SERVER) return renderServerViewer(item, ft, body);

  if (ft === 'office') {
    // Keep the expensive Office renderer out of the library's document.
    const presentation = ['ppt', 'pptx'].includes(ext);
    const card = document.createElement('section');
    card.className = 'office-preview';
    card.insertAdjacentHTML('afterbegin', kentung('study', 116, 'k-pop'));
    const format = document.createElement('span');
    format.className = 'office-format';
    format.textContent = ext.toUpperCase();
    const title = document.createElement('h2');
    title.textContent = item.name;
    const description = document.createElement('p');
    description.textContent = 'Gunakan tombol Buka di tab baru pada daftar materi untuk melihat ' + (presentation ? 'presentasi.' : 'dokumen.');
    const download = document.createElement('button');
    download.className = 'btn';
    download.textContent = 'Download ' + ext.toUpperCase();
    download.onclick = () => downloadItem(id);
    const actions = document.createElement('div');
    actions.className = 'office-preview-actions';
    actions.append(download);
    card.append(format, title, description, actions);
    card.prepend(card.querySelector('.k-sticker'));
    body.replaceChildren(card);
    return;
  }

  if (ft === 'img') {
    imgZoom = 1;
    const img = new Image();
    img.className = 'img-viewer';
    img.referrerPolicy = 'no-referrer';
    img.src = `https://drive.google.com/thumbnail?id=${item.drive_id}&sz=w2400`;
    img.onclick = () => {
      imgZoom = imgZoom===1 ? 2 : 1;
      img.style.transform = `scale(${imgZoom})`;
      img.classList.toggle('zoomed', imgZoom>1);
      updateZoomLabel();
    };
    img.onload = () => {
      if (viewerCurrentId!==id) return;
      body.innerHTML = '';
      body.appendChild(img);
      const ctrl = document.createElement('div');
      ctrl.className = 'zoom-controls';
      ctrl.innerHTML = `
        <button class="zoom-btn" onclick="zoomImg(-0.25)">−</button>
        <span class="zoom-label" id="zoomLabel">100%</span>
        <button class="zoom-btn" onclick="zoomImg(0.25)">+</button>
        <button class="zoom-btn" onclick="zoomReset()" title="Reset">⟳</button>
      `;
      body.appendChild(ctrl);
      window._vImg = img;
    };
    // Gambar belum diproses Drive → tampilkan pratinjau Drive
    img.onerror = () => { if (viewerCurrentId===id) body.innerHTML = `<iframe class="pdf-frame" title="Pratinjau materi" src="${url}" allow="autoplay; fullscreen" allowfullscreen></iframe>`; };

  } else {
    // PDF, audio, and text retain the embedded Google Drive preview.
    body.innerHTML = `<iframe class="pdf-frame" title="Pratinjau materi" src="${url}" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
  }
}

// ——— Pratinjau file dari server sendiri ———
function viewerMsg(pose, html, item) {
  return `<div class="viewer-msg">${kentung(pose, 124, 'k-pop')}<div>${html}</div>${item ? `<div><button class="btn gold" onclick="downloadItem('${item.id}')">Download file</button></div>` : ''}</div>`;
}
function renderServerViewer(item, ft, body) {
  const id = item.id;
  const still = () => viewerCurrentId === id;
  if (ft === 'img') {
    imgZoom = 1;
    const img = new Image();
    img.className = 'img-viewer';
    img.src = item.src;
    img.onclick = () => {
      imgZoom = imgZoom===1 ? 2 : 1;
      img.style.transform = `scale(${imgZoom})`;
      img.classList.toggle('zoomed', imgZoom>1);
      updateZoomLabel();
    };
    img.onload = () => {
      if (!still()) return;
      body.innerHTML = '';
      body.appendChild(img);
      const ctrl = document.createElement('div');
      ctrl.className = 'zoom-controls';
      ctrl.innerHTML = `
        <button class="zoom-btn" onclick="zoomImg(-0.25)">−</button>
        <span class="zoom-label" id="zoomLabel">100%</span>
        <button class="zoom-btn" onclick="zoomImg(0.25)">+</button>
        <button class="zoom-btn" onclick="zoomReset()" title="Reset">⟳</button>`;
      body.appendChild(ctrl);
      window._vImg = img;
    };
    img.onerror = () => { if (still()) body.innerHTML = viewerMsg('think', 'Gambar ini tidak bisa ditampilkan di browser.', item); };
  } else if (ft === 'pdf') {
    renderPdf(body, item.src, item);
  } else if (ft === 'office') {
    if (item.preview) renderPdf(body, item.preview, item);
    else if (item.status === 'processing') body.innerHTML = viewerMsg('run', 'Pratinjau sedang dibuat server. Coba buka lagi sebentar lagi.', item);
    else body.innerHTML = viewerMsg('please', 'Pratinjau tidak tersedia untuk file ini.', item);
  } else if (ft === 'aud') {
    body.innerHTML = `<audio class="audio-viewer" controls autoplay preload="metadata" src="${esc(item.src)}"></audio>`;
  } else if (ft === 'txt') {
    fetch(item.src).then(r => { if (!r.ok) throw new Error(); return r.text(); }).then(t => {
      if (!still()) return;
      const pre = document.createElement('pre');
      pre.className = 'txt-viewer';
      pre.textContent = t.length > 2000000 ? t.slice(0, 2000000) + '\n\n… (terpotong, download untuk melihat seluruhnya)' : t;
      body.innerHTML = ''; body.style.alignItems = 'flex-start';
      body.appendChild(pre);
    }).catch(() => { if (still()) body.innerHTML = viewerMsg('cry', 'File tidak bisa dimuat. Periksa koneksi lalu coba lagi.', item); });
  } else {
    body.innerHTML = viewerMsg('think', 'Pratinjau tidak tersedia untuk jenis file ini.', item);
  }
}

// ——— KUIS ———
// Soal dibuat di browser dari teks PDF / PPT / Word (pratinjau PDF dari server) di folder yang sedang dibuka.
// Soal AI (server mode): dibuat Claude atas permintaan admin, disimpan di server, dipakai semua taruna lebih dulu.
const QUIZ = { folder: null, docs: null, qs: [], i: 0, picks: [], busy: false, failed: [], aiOn: false, ai: [], token: 0, mode: 'mcq', match: null, essay: null, bank: null };
// Bank soal resmi per mapel (dari tentir, lengkap dengan kunci): assets/soal/<mapel>.json — angka = versi (naikkan bila file diubah)
const QUIZ_BANKS = { 'karakter-kebhayangkaraan': 2 };
const quizMapelOf = folder => { const p = folder ? pathTo(folder.id) : []; return (p[0] || folder || {}).name || ''; };
const quizBankSlug = folder => { const k = mapelBadge(quizMapelOf(folder)); return k && QUIZ_BANKS[k] ? k : null; };
async function quizLoadBank(folder) {
  const slug = quizBankSlug(folder);
  if (!slug) return null;
  try {
    const r = await fetch(`assets/soal/${slug}.json?v=${QUIZ_BANKS[slug]}`);
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}
// Sumber soal: file materi (bisa dibuka) atau bank soal tentir
function quizSrcHtml(src, withOpen = true) {
  if (!src) return '';
  if (src.bank) return `📄 Sumber: ${esc(src.name)}`;
  return `📄 Sumber: ${esc(quizSourcePath(src))} · hal. ${src.page}${withOpen ? ` <button class="link-btn" type="button" onclick="openViewer('${src.id}')">Buka materi</button>` : ''}`;
}
function quizQuoteHtml(src) {
  if (!src) return '';
  if (src.bank) return '<p class="quiz-source">Kutipan asli belum tersedia untuk soal bank ini.</p>';
  return `<details class="quiz-quote" data-file="${esc(src.id)}" data-page="${esc(src.page)}">
    <summary>📖 <span class="q-show">Lihat kutipan materi</span><span class="q-hide">Sembunyikan kutipan</span> · hal. ${esc(src.page)}</summary>
    <blockquote>Memuat kutipan…</blockquote>
  </details>`;
}
const quizTextCache = new Map();
function quizFileUrl(it) {
  if (!it || it.is_folder || it.status === 'failed') return '';
  const ft = getFileType(it), ext = itemExt(it);
  if (ft === 'pdf' && it.src) return it.src;
  if (ft === 'office' && it.preview) return it.preview;
  if ((ext === 'txt' || ext === 'md') && it.src) return it.src;
  return '';
}
function isTentirFolder(name) {
  return /^tentir\s+(pdf|ppt)$/i.test(name.trim());
}
function quizSources(folderId, { tentir = false } = {}) {
  const out = [], seen = new Set();
  const children = new Map();
  for (const item of allItems) {
    const parent = item.folder_id || null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(item);
  }
  const walk = (fid, depth, inTentir) => {
    for (const c of children.get(fid) || []) {
      if (out.length >= 40) return;
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      // blangko / formulir kosong tidak berisi materi → tidak perlu diunduh
      if (c.is_folder) {
        if (depth < 12) walk(c.id, depth + 1, inTentir || isTentirFolder(c.name));
      } else if (inTentir && quizFileUrl(c) && !/\b(blangko|blanko|formulir)\b/i.test(c.name)) out.push(c);
    }
  };
  walk(folderId, 0, !tentir);
  return out.slice(0, 40);
}
// Teks satu halaman PDF. page.getTextContent() memakai `for await` pada ReadableStream, yang tidak didukung
// Safari — jadi stream dibaca sendiri dengan reader.read() (jalan di semua browser).
async function pdfPageText(page) {
  const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
  const items = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      items.push(...(value.items || []));
    }
  } finally { reader.releaseLock?.(); }
  // potongan kata disambung berdasarkan posisinya ("pe" "nyi" "di" "kan" → "penyidikan")
  const { joinTextItems } = await import(new URL('assets/quiz.mjs?v=6', location.href).href);
  return joinTextItems(items);
}
async function startQuiz(opts = {}) {
  if (!QUIZ_ENABLED) return;
  try {
    await loadScript('assets/quiz-screen.js?v=5');
    await runQuiz(opts);
  } catch (error) {
    toast('Kuis gagal dimuat. Coba lagi.', 'error');
  }
}

// PDF dirender dengan pdf.js (juga jalan di HP Android yang tidak punya penampil PDF bawaan)
let pdfLibPromise = null;
function loadPdfJs() {
  return pdfLibPromise || (pdfLibPromise = import(new URL(PDF_JS, location.href).href).then(lib => {
    lib.GlobalWorkerOptions.workerSrc = new URL(PDF_WORKER, location.href).href;
    return lib;
  }).catch(e => { pdfLibPromise = null; throw e; }));
}
// ——— Pembaca PDF untuk belajar (PDF dan pratinjau PPT/Word) ———
// Lompat halaman, zoom, daftar halaman, cari kata, penanda, catatan per halaman, progres baca,
// lanjut dari halaman terakhir, mode fokus, dan latihan soal dari file ini.
// Penanda/catatan/progres disimpan di perangkat ini (localStorage) per file.
const PDFR_KEY = id => 'akpol_pdf_' + id;
function pdfState(id) {
  const s = store(PDFR_KEY(id), {}) || {};
  return { last: s.last || 1, seen: Array.isArray(s.seen) ? s.seen : [], pages: s.pages || 0, marks: Array.isArray(s.marks) ? s.marks : [], notes: s.notes && typeof s.notes === 'object' ? s.notes : {}, zoom: s.zoom || 1 };
}
function pdfSave() { if (PDFR) storeSet(PDFR_KEY(PDFR.item.id), { ...PDFR.st, t: Date.now() }); }
// Persen halaman yang sudah dibaca (untuk daftar file); null bila belum pernah dibuka
function pdfProgress(id) {
  const s = store(PDFR_KEY(id), null);
  if (!s || !s.pages || !Array.isArray(s.seen) || !s.seen.length) return null;
  return Math.round(Math.min(1, s.seen.length / s.pages) * 100);
}
let PDFR = null;
const PDFR_ICON = {
  thumbs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="3" width="7" height="8" rx="1.5"/><rect x="13" y="3" width="7" height="8" rx="1.5"/><rect x="4" y="13" width="7" height="8" rx="1.5"/><rect x="13" y="13" width="7" height="8" rx="1.5"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 5 8 12 15 19"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 5 16 12 9 19"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="12" x2="18" y2="12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="12" x2="18" y2="12"/><line x1="12" y1="6" x2="12" y2="18"/></svg>',
  fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="7 8 3 12 7 16"/><polyline points="17 8 21 12 17 16"/><line x1="3" y1="12" x2="21" y2="12"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><line x1="16" y1="16" x2="21" y2="21"/></svg>',
  mark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>',
  notes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h10l4 4v14H5z"/><line x1="8.5" y1="11" x2="15.5" y2="11"/><line x1="8.5" y1="15" x2="13.5" y2="15"/></svg>',
  quiz: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7"/><circle cx="12" cy="17.2" r=".6" fill="currentColor"/></svg>',
  focus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 9 4 4 9 4"/><polyline points="15 4 20 4 20 9"/><polyline points="20 15 20 20 15 20"/><polyline points="9 20 4 20 4 15"/></svg>',
};
const pdfBtn = (icon, label, onclick, extra = '') => `<button type="button" class="pdfr-btn" onclick="${onclick}" title="${label}" aria-label="${label}" ${extra}>${PDFR_ICON[icon]}</button>`;
const pdfSideBtn = (side, icon, label, text) => `<button type="button" class="pdfr-btn pdfr-tool" data-side="${side}" onclick="pdfSide('${side}')" title="${label}" aria-label="${label}" aria-pressed="false">${PDFR_ICON[icon]}<span>${text}</span></button>`;

async function renderPdf(body, url, item) {
  const id = viewerCurrentId;
  if (PDFR) PDFR.cleanup();
  try {
    const lib = await loadPdfJs();
    const task = lib.getDocument({ url, isEvalSupported: false });
    const doc = await task.promise;
    if (viewerCurrentId !== id) { task.destroy(); return; }
    window._vPdf = task;
    const N = doc.numPages;
    const st = pdfState(item.id);
    st.pages = N;
    st.last = Math.min(Math.max(1, st.last), N);
    const learn = SERVER && !ADMIN_SPACE && item.folder_id;
    body.style.alignItems = 'stretch';
    body.innerHTML = `<div class="pdfr" id="pdfr">
      <div class="pdfr-bar" role="toolbar" aria-label="Alat baca">
        <div class="pdfr-grp">
          ${pdfSideBtn('thumbs', 'thumbs', 'Daftar halaman', 'Halaman')}
          ${pdfBtn('prev', 'Halaman sebelumnya (←)', 'pdfGo(PDFR.cur - 1)')}
          <label class="pdfr-pageno"><input id="pdfrPage" type="text" inputmode="numeric" value="${st.last}" aria-label="Nomor halaman, ketik lalu Enter" onkeydown="if(event.key==='Enter'){pdfGo(parseInt(this.value,10)||1);this.blur();}" onfocus="this.select()"><span>/ ${N}</span></label>
          ${pdfBtn('next', 'Halaman berikutnya (→)', 'pdfGo(PDFR.cur + 1)')}
        </div>
        <div class="pdfr-grp pdfr-zoomgrp">
          ${pdfBtn('minus', 'Perkecil (−)', 'pdfZoom(PDFR.zoom / 1.2)')}
          <button type="button" class="pdfr-zoomlbl" id="pdfrZoom" onclick="pdfZoom(1)" title="Kembali ke 100%">100%</button>
          ${pdfBtn('plus', 'Perbesar (+)', 'pdfZoom(PDFR.zoom * 1.2)')}
          ${pdfBtn('fit', 'Pas selebar layar', 'pdfZoom(PDFR.fitZoom(), true)')}
        </div>
        <div class="pdfr-grp">
          ${pdfSideBtn('search', 'search', 'Cari kata di materi (/)', 'Cari')}
          <button type="button" class="pdfr-btn pdfr-tool" id="pdfrMarkBtn" onclick="pdfToggleMark()" title="Tandai halaman ini (B)" aria-label="Tandai halaman ini" aria-pressed="false">${PDFR_ICON.mark}<span>Tandai</span></button>
          ${pdfSideBtn('notes', 'notes', 'Penanda & catatan', 'Catatan')}
          ${learn && QUIZ_ENABLED ? `<button type="button" class="pdfr-btn pdfr-tool" onclick="startFileQuiz('${item.id}')" title="Latihan soal dari materi ini" aria-label="Latihan soal dari materi ini">${PDFR_ICON.quiz}<span>Latihan</span></button>` : ''}
          ${pdfBtn('focus', 'Mode fokus (layar penuh)', 'pdfFocus()')}
        </div>
      </div>
      <div class="pdfr-progress" title="Progres membaca"><i id="pdfrProg"></i><span id="pdfrProgLbl"></span></div>
      <div class="pdfr-main">
        <aside class="pdfr-side" id="pdfrSide" hidden></aside>
        <div class="pdf-pages" id="pdfrPages" tabindex="-1"></div>
      </div>
    </div>`;
    const pagesEl = document.getElementById('pdfrPages');
    const first = await doc.getPage(1);
    const vp1 = first.getViewport({ scale: 1 });
    const R = PDFR = { doc, item, st, N, cur: st.last, zoom: st.zoom, side: null, texts: null, pages: [], pagesEl, gen: 0, ratio: vp1.width / vp1.height };
    for (let n = 1; n <= N; n++) {
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.n = n;
      el.style.aspectRatio = `${vp1.width} / ${vp1.height}`;
      el.innerHTML = `<span class="pdf-page-no">${n}</span><span class="pdf-page-mark" hidden>🔖</span>`;
      pagesEl.appendChild(el);
      R.pages.push(el);
    }
    // lebar dasar = selebar area baca (maks. 980 px), dikali zoom
    R.baseW = () => Math.max(200, Math.min(pagesEl.clientWidth - 24, 980));
    R.fitZoom = () => Math.max(0.4, Math.min(4, (pagesEl.clientWidth - 24) / R.baseW()));
    R.applyWidth = () => pagesEl.style.setProperty('--pw', Math.round(R.baseW() * R.zoom) + 'px');
    R.applyWidth();
    document.getElementById('pdfrZoom').textContent = Math.round(R.zoom * 100) + '%';

    const draw = async el => {
      const gen = R.gen;
      if (el.dataset.gen === String(gen) || el.dataset.busy) return;
      el.dataset.busy = '1';
      try {
        const page = await doc.getPage(Number(el.dataset.n));
        if (PDFR !== R) return;
        const vp0 = page.getViewport({ scale: 1 });
        el.style.aspectRatio = `${vp0.width} / ${vp0.height}`;
        const scale = el.clientWidth / vp0.width * Math.min(2, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise;
        if (PDFR !== R) return;
        el.querySelector('canvas')?.remove();     // ganti gambar lama sesudah yang baru siap (tidak berkedip)
        el.prepend(c);
        el.dataset.gen = String(gen);
      } catch (e) { console.warn('Halaman PDF gagal digambar', e); }
      finally { delete el.dataset.busy; if (R.gen !== gen && R.visible.has(el)) draw(el); }
    };
    R.visible = new Set();
    R.io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) { R.visible.add(e.target); draw(e.target); } else R.visible.delete(e.target);
      }
    }, { root: pagesEl, rootMargin: '800px 0px' });
    R.pages.forEach(el => R.io.observe(el));
    R.redraw = () => { R.gen++; R.visible.forEach(draw); };

    // halaman yang sedang dibaca = yang menempati sepertiga atas layar
    let seenTimer = null;
    const track = () => {
      const y = pagesEl.scrollTop + pagesEl.clientHeight / 3;
      let lo = 0, hi = R.pages.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (R.pages[mid].offsetTop <= y) lo = mid; else hi = mid - 1; }
      const n = lo + 1;
      if (n !== R.cur) { R.cur = n; pdfUpdateUi(); }
      clearTimeout(seenTimer);
      // dihitung "sudah dibaca" bila halaman dibuka ± 1,5 detik
      seenTimer = setTimeout(() => {
        if (PDFR !== R) return;
        if (!st.seen.includes(R.cur)) { st.seen.push(R.cur); pdfUpdateProgress(); }
        st.last = R.cur; pdfSave();
      }, 1500);
    };
    let raf = 0;
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; track(); }); };
    pagesEl.addEventListener('scroll', onScroll, { passive: true });
    let rz = null;
    const onResize = () => { clearTimeout(rz); rz = setTimeout(() => R.relayout(), 200); };
    // tata ulang lebar halaman (ukuran jendela / panel samping berubah); mode "pas selebar layar" tetap pas
    R.relayout = () => {
      if (PDFR !== R) return;
      const n = R.cur;
      if (R.fitMode) { R.zoom = R.fitZoom(); document.getElementById('pdfrZoom').textContent = Math.round(R.zoom * 100) + '%'; }
      R.applyWidth(); R.redraw(); pdfGo(n, false);
    };
    window.addEventListener('resize', onResize);
    const onKey = e => {
      if (PDFR !== R || !document.getElementById('viewerOverlay').classList.contains('open')) return;
      if (e.target.closest('input, textarea') || e.metaKey || e.altKey) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); pdfSide('search', true); }
        return;
      }
      const k = e.key;
      if (e.ctrlKey && k.toLowerCase() === 'f') { e.preventDefault(); pdfSide('search', true); return; }
      if (e.ctrlKey) return;
      if (k === 'ArrowRight' || k === 'PageDown' || k === 'j') { e.preventDefault(); pdfGo(R.cur + 1); }
      else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'k') { e.preventDefault(); pdfGo(R.cur - 1); }
      else if (k === 'Home') { e.preventDefault(); pdfGo(1); }
      else if (k === 'End') { e.preventDefault(); pdfGo(R.N); }
      else if (k === '+' || k === '=') { e.preventDefault(); pdfZoom(R.zoom * 1.2); }
      else if (k === '-') { e.preventDefault(); pdfZoom(R.zoom / 1.2); }
      else if (k === '/') { e.preventDefault(); pdfSide('search', true); }
      else if (k === 'b' || k === 'B') { e.preventDefault(); pdfToggleMark(); }
      else if (k === 'n' || k === 'N') { e.preventDefault(); pdfSide('notes', true); }
    };
    document.addEventListener('keydown', onKey);
    R.cleanup = () => {
      clearTimeout(seenTimer); clearTimeout(rz); clearTimeout(R.noteTimer);
      pdfFlushNote();
      R.io.disconnect(); R.thumbIo?.disconnect();
      pagesEl.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKey);
      document.getElementById('viewerOverlay')?.classList.remove('pdfr-focus');
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      if (PDFR === R) PDFR = null;
    };

    pdfUpdateUi();
    pdfUpdateProgress();
    // lanjut dari halaman terakhir yang dibaca di perangkat ini
    if (st.last > 1) {
      requestAnimationFrame(() => pdfGo(st.last, false));
      toast(`Lanjut membaca dari halaman ${st.last}`, 'info');
    }
  } catch (e) {
    console.warn('pdf.js gagal, memakai penampil bawaan browser:', e);
    if (viewerCurrentId === id) body.innerHTML = `<iframe class="pdf-frame" src="${esc(url)}"></iframe>`;
  }
}

function pdfGo(n, smooth = true) {
  const R = PDFR;
  if (!R) return;
  n = Math.max(1, Math.min(R.N, Math.round(n) || 1));
  const el = R.pages[n - 1];
  R.pagesEl.scrollTo({ top: el.offsetTop - 8, behavior: smooth && Math.abs(n - R.cur) <= 2 ? 'smooth' : 'instant' });
  R.cur = n;
  pdfUpdateUi();
}
function pdfZoom(z, fit = false) {
  const R = PDFR;
  if (!R) return;
  const n = R.cur;
  R.fitMode = fit;
  R.zoom = Math.max(0.4, Math.min(4, Math.round(z * 100) / 100));
  R.st.zoom = R.zoom; pdfSave();
  document.getElementById('pdfrZoom').textContent = Math.round(R.zoom * 100) + '%';
  R.applyWidth();
  R.redraw();
  pdfGo(n, false);
}
function pdfUpdateUi() {
  const R = PDFR;
  if (!R) return;
  const inp = document.getElementById('pdfrPage');
  if (inp && document.activeElement !== inp) inp.value = R.cur;
  const marked = R.st.marks.includes(R.cur);
  const mb = document.getElementById('pdfrMarkBtn');
  if (mb) { mb.setAttribute('aria-pressed', String(marked)); mb.classList.toggle('on', marked); }
  R.pages.forEach(el => { el.querySelector('.pdf-page-mark').hidden = !R.st.marks.includes(Number(el.dataset.n)); });
  const side = document.getElementById('pdfrSide');
  side?.querySelectorAll('[data-page]').forEach(b => b.classList.toggle('cur', Number(b.dataset.page) === R.cur));
  if (R.side === 'notes') pdfNotesSyncPage();
}
function pdfUpdateProgress() {
  const R = PDFR;
  if (!R) return;
  const pct = Math.round(Math.min(1, R.st.seen.length / R.N) * 100);
  document.getElementById('pdfrProg').style.width = pct + '%';
  document.getElementById('pdfrProgLbl').textContent = pct >= 95 ? '✅ Selesai dibaca' : `${pct}% dibaca · ${R.st.seen.length}/${R.N} halaman`;
}
function pdfToggleMark() {
  const R = PDFR;
  if (!R) return;
  const i = R.st.marks.indexOf(R.cur);
  if (i >= 0) R.st.marks.splice(i, 1); else { R.st.marks.push(R.cur); R.st.marks.sort((a, b) => a - b); }
  pdfSave();
  toast(i >= 0 ? `Penanda halaman ${R.cur} dihapus` : `Halaman ${R.cur} ditandai 🔖`, 'success');
  pdfUpdateUi();
  if (R.side === 'notes') pdfRenderSide();
}
function pdfFocus() {
  const ov = document.getElementById('viewerOverlay');
  if (document.fullscreenElement) { document.exitFullscreen?.(); ov.classList.remove('pdfr-focus'); return; }
  if (ov.classList.contains('pdfr-focus')) { ov.classList.remove('pdfr-focus'); return; }
  ov.classList.add('pdfr-focus');
  ov.requestFullscreen?.().catch(() => {}); // iPhone tidak mendukung layar penuh: cukup sembunyikan kepala penampil
  const R = PDFR;
  if (R) setTimeout(() => R.relayout(), 300);
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) document.getElementById('viewerOverlay')?.classList.remove('pdfr-focus');
});

// ——— Panel samping: daftar halaman / cari / penanda & catatan ———
function pdfSide(which, force = false) {
  const R = PDFR;
  if (!R) return;
  pdfFlushNote();
  R.side = R.side === which && !force ? null : which;
  document.querySelectorAll('#pdfr [data-side]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.side === R.side)));
  const side = document.getElementById('pdfrSide');
  side.hidden = !R.side;
  R.thumbIo?.disconnect(); R.thumbIo = null;
  if (R.side) pdfRenderSide();
  else R.pagesEl.focus({ preventScroll: true });
  R.relayout();
}
function pdfRenderSide() {
  const R = PDFR, side = document.getElementById('pdfrSide');
  if (!R || !side || !R.side) return;
  const head = title => `<div class="pdfr-side-head"><b>${title}</b><button type="button" class="pdfr-btn" onclick="pdfSide(null)" aria-label="Tutup panel">✕</button></div>`;
  if (R.side === 'thumbs') {
    side.innerHTML = head('Halaman') + `<div class="pdfr-thumbs">${R.pages.map((_, i) => `<button type="button" class="pdfr-thumb${i + 1 === R.cur ? ' cur' : ''}" data-page="${i + 1}" onclick="pdfGo(${i + 1})" aria-label="Halaman ${i + 1}"><span class="pdfr-thumb-img" style="aspect-ratio:${R.ratio}"></span><span>${i + 1}${R.st.marks.includes(i + 1) ? ' 🔖' : ''}${R.st.notes[i + 1] ? ' 📝' : ''}${R.st.seen.includes(i + 1) ? '' : ' •'}</span></button>`).join('')}</div>
      <p class="pdfr-hint">• = belum dibaca</p>`;
    R.thumbIo = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) { R.thumbIo.unobserve(e.target); pdfThumb(e.target); }
    }, { root: side, rootMargin: '300px 0px' });
    side.querySelectorAll('.pdfr-thumb').forEach(b => R.thumbIo.observe(b));
    side.querySelector('.pdfr-thumb.cur')?.scrollIntoView({ block: 'center' });
  } else if (R.side === 'search') {
    side.innerHTML = head('Cari di materi') + `<input type="search" class="pdfr-search" id="pdfrSearch" placeholder="Ketik kata, mis. TKP" autocomplete="off" oninput="pdfSearchSoon(this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();pdfSearchNext();}"><div class="pdfr-results" id="pdfrResults"><p class="pdfr-hint">Ketik minimal 2 huruf. Tekan Enter untuk lompat ke hasil berikutnya.</p></div>`;
    const inp = document.getElementById('pdfrSearch');
    if (R.lastQuery) { inp.value = R.lastQuery; pdfSearch(R.lastQuery); }
    setTimeout(() => inp.focus(), 30);
  } else if (R.side === 'notes') {
    const notes = Object.keys(R.st.notes).map(Number).filter(n => R.st.notes[n]).sort((a, b) => a - b);
    side.innerHTML = head('Penanda & catatan') + `
      <label class="pdfr-note-lbl" for="pdfrNote">Catatan halaman <b id="pdfrNotePage">${R.cur}</b></label>
      <textarea id="pdfrNote" class="pdfr-note" rows="5" placeholder="Tulis ringkasan / poin penting halaman ini… (tersimpan otomatis di perangkat ini)" oninput="pdfNoteInput()">${esc(R.st.notes[R.cur] || '')}</textarea>
      <h5>🔖 Halaman ditandai (${R.st.marks.length})</h5>
      ${R.st.marks.length ? `<div class="pdfr-chips">${R.st.marks.map(n => `<button type="button" class="pdfr-chip" data-page="${n}" onclick="pdfGo(${n})">hal. ${n}</button>`).join('')}</div>` : '<p class="pdfr-hint">Tekan <b>Tandai</b> (atau tombol B) untuk menandai halaman penting.</p>'}
      <h5>📝 Semua catatan (<span id="pdfrNoteCount">${notes.length}</span>)</h5>
      ${notes.length ? `<div class="pdfr-notelist">${notes.map(n => `<button type="button" class="pdfr-noteitem" data-page="${n}" onclick="pdfGo(${n})"><b>hal. ${n}</b> ${esc(R.st.notes[n].slice(0, 140))}${R.st.notes[n].length > 140 ? '…' : ''}</button>`).join('')}</div>
        <button type="button" class="btn small" onclick="pdfExportNotes()">⬇ Unduh catatan (.txt)</button>` : '<p class="pdfr-hint">Belum ada catatan.</p>'}`;
    R.notePage = R.cur;
  }
  pdfUpdateUi();
}
async function pdfThumb(btn) {
  const R = PDFR;
  if (!R) return;
  try {
    const page = await R.doc.getPage(Number(btn.dataset.page));
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 220 / vp0.width });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise;
    btn.querySelector('.pdfr-thumb-img')?.replaceChildren(c);
  } catch (e) { /* gambar kecil tidak wajib */ }
}

// Catatan: tersimpan otomatis per halaman
function pdfNoteInput() {
  const R = PDFR;
  if (!R) return;
  clearTimeout(R.noteTimer);
  R.noteTimer = setTimeout(pdfFlushNote, 400);
}
function pdfFlushNote() {
  const R = PDFR, ta = document.getElementById('pdfrNote');
  if (!R || !ta || R.notePage == null) return;
  const v = ta.value.trim();
  if (v) R.st.notes[R.notePage] = ta.value; else delete R.st.notes[R.notePage];
  pdfSave();
  const cnt = document.getElementById('pdfrNoteCount');
  if (cnt) cnt.textContent = Object.keys(R.st.notes).length;
}
function pdfNotesSyncPage() {
  const R = PDFR, ta = document.getElementById('pdfrNote');
  if (!R || !ta || R.notePage === R.cur) return;
  pdfFlushNote();
  R.notePage = R.cur;
  ta.value = R.st.notes[R.cur] || '';
  document.getElementById('pdfrNotePage').textContent = R.cur;
}
function pdfExportNotes() {
  const R = PDFR;
  if (!R) return;
  pdfFlushNote();
  const ns = Object.keys(R.st.notes).map(Number).sort((a, b) => a - b);
  const text = [`Catatan: ${R.item.name}`, `Disimpan: ${new Date().toLocaleString('id-ID')}`, '',
    ...(R.st.marks.length ? ['Halaman ditandai: ' + R.st.marks.join(', '), ''] : []),
    ...ns.flatMap(n => [`— Halaman ${n} —`, R.st.notes[n].trim(), ''])].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = 'Catatan - ' + R.item.name.replace(/\.[^.]+$/, '') + '.txt';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Cari kata: teks semua halaman dibaca sekali, lalu hasil ditampilkan dengan potongan kalimatnya
let pdfSearchTimer = null;
function pdfSearchSoon(q) { clearTimeout(pdfSearchTimer); pdfSearchTimer = setTimeout(() => pdfSearch(q), 250); }
async function pdfLoadTexts(onProgress) {
  const R = PDFR;
  if (R.texts) return R.texts;
  if (!R.textsPromise) R.textsPromise = (async () => {
    const out = [];
    for (let n = 1; n <= R.N; n++) {
      if (PDFR !== R) return out;
      try { out.push(await pdfPageText(await R.doc.getPage(n))); } catch { out.push(''); }
      onProgress?.(n);
    }
    R.texts = out;
    return out;
  })();
  return R.textsPromise;
}
async function pdfSearch(q) {
  const R = PDFR, box = document.getElementById('pdfrResults');
  if (!R || !box) return;
  q = q.trim();
  R.lastQuery = q; R.hits = []; R.hitIdx = -1;
  if (q.length < 2) { box.innerHTML = '<p class="pdfr-hint">Ketik minimal 2 huruf. Tekan Enter untuk lompat ke hasil berikutnya.</p>'; return; }
  if (!R.texts) box.innerHTML = '<p class="pdfr-hint" id="pdfrReading">Membaca teks materi…</p>';
  const texts = await pdfLoadTexts(n => { const el = document.getElementById('pdfrReading'); if (el) el.textContent = `Membaca teks materi… ${n}/${R.N}`; });
  if (PDFR !== R || R.lastQuery !== q || !document.getElementById('pdfrResults')) return;
  if (!texts.join('').trim()) { box.innerHTML = '<p class="pdfr-hint">Materi ini berupa gambar/scan, jadi teksnya tidak bisa dicari.</p>'; return; }
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const nq = norm(q);
  const hits = [];
  texts.forEach((t, i) => {
    const flat = t.replace(/\s+/g, ' ');
    const nt = norm(flat);
    let from = 0, k, perPage = 0;
    while ((k = nt.indexOf(nq, from)) >= 0 && perPage < 20) {
      hits.push({ page: i + 1, before: flat.slice(Math.max(0, k - 50), k), hit: flat.slice(k, k + q.length), after: flat.slice(k + q.length, k + q.length + 70) });
      from = k + nq.length; perPage++;
    }
  });
  R.hits = hits;
  const pages = new Set(hits.map(h => h.page)).size;
  box.innerHTML = hits.length
    ? `<p class="pdfr-hint"><b>${hits.length}</b> hasil di <b>${pages}</b> halaman</p>` + hits.slice(0, 300).map((h, j) =>
      `<button type="button" class="pdfr-hit" data-page="${h.page}" data-hit="${j}" onclick="pdfSearchJump(${j})"><b>hal. ${h.page}</b> …${esc(h.before)}<mark>${esc(h.hit)}</mark>${esc(h.after)}…</button>`).join('')
    : `<p class="pdfr-hint">Tidak ada “${esc(q)}” di materi ini.</p>`;
  pdfUpdateUi();
}
function pdfSearchJump(j) {
  const R = PDFR;
  if (!R || !R.hits[j]) return;
  R.hitIdx = j;
  document.querySelectorAll('.pdfr-hit').forEach(b => b.classList.toggle('sel', Number(b.dataset.hit) === j));
  pdfGo(R.hits[j].page);
}
function pdfSearchNext() {
  const R = PDFR;
  if (!R || !R.hits || !R.hits.length) return;
  pdfSearchJump((R.hitIdx + 1) % R.hits.length);
  document.querySelector('.pdfr-hit.sel')?.scrollIntoView({ block: 'nearest' });
}

// Latihan soal dari satu file (dibuka dari pembaca PDF)
function startFileQuiz(itemId) {
  const it = allItems.find(i => i.id === itemId);
  if (!it || !it.folder_id || QUIZ.busy) return;
  const folder = allItems.find(f => f.id === it.folder_id);
  closeViewer();
  startQuiz({ folder: { id: folder.id, name: folder.name }, fileId: it.id, title: it.name });
}

function closeViewer() {
  const ov = document.getElementById('viewerOverlay');
  if (!ov.classList.contains('open')) return;
  const hadPdf = !!PDFR;
  if (PDFR) PDFR.cleanup(); // sebelum isi dikosongkan: catatan yang belum tersimpan ikut disimpan
  ov.classList.remove('open');
  document.body.style.overflow = viewerPreviousOverflow;
  const b = document.getElementById('viewerBody');
  b.innerHTML=''; b.style.alignItems='center';
  viewerCurrentId = null;
  window._vImg = null;
  if (window._vPdfObs) { window._vPdfObs.disconnect(); window._vPdfObs = null; }
  if (hadPdf && loaded && currentView !== 'videos') { // progres baca di daftar ikut terbarui
    const keep = viewerReturnFocus && viewerReturnFocus.closest('.file-item')?.dataset.id;
    renderFiles();
    if (keep) viewerReturnFocus = document.querySelector(`.file-item[data-id="${keep}"] .row-main`) || viewerReturnFocus;
  }
  if (window._vPdf) { const t = window._vPdf; window._vPdf = null; try { t.destroy(); } catch (e) { /* sudah ditutup */ } }
  if (viewerReturnFocus && viewerReturnFocus.isConnected) viewerReturnFocus.focus({ preventScroll: true });
  viewerReturnFocus = null;
}

function zoomImg(delta) {
  if (!window._vImg) return;
  imgZoom = Math.max(0.3, Math.min(5, imgZoom+delta));
  window._vImg.style.transform = `scale(${imgZoom})`;
  window._vImg.classList.toggle('zoomed', imgZoom>1);
  updateZoomLabel();
}
function zoomReset() {
  if (!window._vImg) return;
  imgZoom=1;
  window._vImg.style.transform='scale(1)';
  window._vImg.classList.remove('zoomed');
  updateZoomLabel();
}
function updateZoomLabel() {
  const el = document.getElementById('zoomLabel');
  if (el) el.textContent = Math.round(imgZoom*100)+'%';
}

document.addEventListener('keydown', e => { if (e.key==='Escape') closeViewer(); });

// ——— DRAG TO MOVE ———
let dragItemId = null;
let dragGhost = null;

function onItemDragStart(e, id) {
  if (!canEdit()) { e.preventDefault(); return; }
  dragItemId = id;
  const item = allItems.find(i=>i.id===id);
  if (!item) return;

  // Custom ghost image
  dragGhost = document.createElement('div');
  dragGhost.className = 'drag-ghost';
  dragGhost.textContent = item.name;
  document.body.appendChild(dragGhost);
  e.dataTransfer.setDragImage(dragGhost, 0, 0);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', id);

  setTimeout(() => {
    const el = document.querySelector(`.file-item[data-id="${id}"]`);
    if (el) el.classList.add('dragging');
  }, 0);
}

function onItemDragEnd(e) {
  dragItemId = null;
  if (dragGhost) { dragGhost.remove(); dragGhost = null; }
  document.querySelectorAll('.file-item.dragging').forEach(el => el.classList.remove('dragging'));
  document.querySelectorAll('.file-item.drag-over-folder').forEach(el => el.classList.remove('drag-over-folder'));
}

// Drag over folder
function onFolderDragOver(e, folderId) {
  if (!dragItemId || dragItemId === folderId) return; // jangan drop ke diri sendiri
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.file-item.drag-over-folder').forEach(el => el.classList.remove('drag-over-folder'));
  const el = document.querySelector(`.file-item[data-id="${folderId}"]`);
  if (el) el.classList.add('drag-over-folder');
}

function onFolderDragLeave(e) {
  // Hanya hapus jika benar-benar meninggalkan elemen (bukan child)
  if (!e.currentTarget.contains(e.relatedTarget)) {
    e.currentTarget.classList.remove('drag-over-folder');
  }
}

async function onFolderDrop(e, folderId) {
  e.preventDefault();
  e.stopPropagation();
  const folderName = allItems.find(i=>i.id===folderId)?.name;
  const id = dragItemId || e.dataTransfer.getData('text/plain');
  if (!id || id === folderId) return;

  // Cegah drop folder ke dalam subfolder-nya sendiri
  if (isDescendant(folderId, id)) {
    toast('Tidak bisa memindahkan folder ke dalam subfolder-nya sendiri', 'error');
    return;
  }

  await moveItem(id, folderId, folderName);
}

// Drop ke folder parent (naik satu level)
function onParentDragOver(e) {
  if (!dragItemId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.getElementById('dropToParent').classList.add('drag-over');
}
function onParentDragLeave(e) {
  document.getElementById('dropToParent').classList.remove('drag-over');
}
async function onParentDrop(e) {
  e.preventDefault();
  document.getElementById('dropToParent').classList.remove('drag-over');
  const id = dragItemId || e.dataTransfer.getData('text/plain');
  if (!id) return;
  // Target = folder parent dari currentPath (satu level di atas)
  const parentId = currentPath.length >= 2 ? currentPath[currentPath.length-2].id : null;
  const parentName = parentId ? currentPath[currentPath.length-2].name : ROOT_NAME;
  await moveItem(id, parentId, parentName);
}

// Cek apakah targetId adalah turunan dari sourceId
function isDescendant(targetId, sourceId) {
  let check = allItems.find(i=>i.id===targetId);
  while (check) {
    if (check.folder_id === sourceId) return true;
    check = allItems.find(i=>i.id===check.folder_id);
  }
  return false;
}

async function moveItem(itemId, targetFolderId, targetName) {
  const item = allItems.find(i=>i.id===itemId);
  if (!item || needAdmin()) return;
  if ((item.folder_id||null) === (targetFolderId||null)) return; // sudah di sana

  try {
    // Update di database
    await apiPost('move', { id: itemId, folder_id: targetFolderId });

    // Update local state
    item.folder_id = targetFolderId;
    renderBreadcrumb(); renderStats(); renderFiles();
    toast(`“${item.name}” dipindahkan ke ${targetName||ROOT_NAME}`);
  } catch(e) {
    toast('Gagal memindahkan: ' + e.message, 'error');
  }
}

const dz=document.getElementById('dropZone');
dz.addEventListener('dragover',e=>{e.preventDefault();dz.classList.add('drag');});
dz.addEventListener('dragleave',()=>dz.classList.remove('drag'));
dz.addEventListener('drop',e=>{e.preventDefault();e.stopPropagation();dz.classList.remove('drag');if(!dragItemId)handleFiles(e.dataTransfer.files);});
// Cegah browser membuka file saat file dari komputer dijatuhkan di luar upload zone; upload saja
window.addEventListener('dragover',e=>{if(!dragItemId)e.preventDefault();});
window.addEventListener('drop',e=>{if(dragItemId)return;e.preventDefault();if(e.dataTransfer.files.length && isManageView())handleFiles(e.dataTransfer.files);});
document.getElementById('videoInput').addEventListener('change',e=>{if(e.target.files.length)handleFiles(e.target.files);e.target.value='';});
document.getElementById('fileInput').addEventListener('change',e=>{if(e.target.files.length)handleFiles(e.target.files);e.target.value='';});
document.querySelectorAll('.modal-overlay').forEach(el=>el.addEventListener('click',e=>{if(e.target===el)hideModal(el.id);}));

// ——— WATCH PAGE: pemutar video ———
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
  replay: '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>',
  volLow: '<svg viewBox="0 0 24 24"><path d="M18.5 12A4.5 4.5 0 0 0 16 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z"/></svg>',
  fs: '<svg viewBox="0 0 24 24"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>',
  fsExit: '<svg viewBox="0 0 24 24"><path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>',
};
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const W = { item: null, kind: null, video: null, yt: null, ytTimer: null, idleTimer: null, clickTimer: null, endTimer: null, fallbackTimer: null, lastTap: 0, ptype: 'mouse', drag: false, saveAt: 0 };
const $ = id => document.getElementById(id);

// Penyimpanan lokal (posisi tonton, volume, kecepatan, putar otomatis)
function store(k, def) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? def; } catch (e) { return def; } }
function storeSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function getPos(id) { return store('akpol_pos', {})[id]; }
function setPos(id, t, d) { const p = store('akpol_pos', {}); p[id] = { t, d, u: Date.now() }; storeSet('akpol_pos', p); }
function autoplayOn() { return store('akpol_autoplay', true); }

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}
function watchedBar(id) {
  const p = getPos(id);
  if (!p || !p.d) return '';
  const pct = Math.min(100, Math.round(p.t / p.d * 100));
  return pct >= 2 ? `<div class="watched-bar"><i style="width:${pct}%"></i></div>` : '';
}
function durBadge(id) {
  const p = getPos(id);
  const d = p && p.d ? p.d : (allItems.find(i => i.id === id) || {}).duration;
  return d ? `<span class="un-dur">${fmtTime(d)}</span>` : '';
}

// Adapter: perintah yang sama untuk video Drive (<video>) dan YouTube
const P = {
  ok() { return W.kind === 'native' || (W.kind === 'yt' && W.yt && W.yt.getPlayerState); },
  play() { if (W.kind === 'native') W.video.play().catch(() => {}); else if (P.ok()) W.yt.playVideo(); },
  pause() { if (W.kind === 'native') W.video.pause(); else if (P.ok()) W.yt.pauseVideo(); },
  paused() { return W.kind === 'native' ? W.video.paused : !(P.ok() && W.yt.getPlayerState() === 1); },
  time() { return W.kind === 'native' ? W.video.currentTime : (P.ok() ? W.yt.getCurrentTime() : 0); },
  dur() { return W.kind === 'native' ? (W.video.duration || 0) : (P.ok() ? W.yt.getDuration() : 0); },
  seek(t) {
    const d = P.dur(); t = Math.max(0, d ? Math.min(d - 0.05, t) : t);
    if (W.kind === 'native') W.video.currentTime = t; else if (P.ok()) W.yt.seekTo(t, true);
  },
  vol(v) {
    if (v === undefined) return W.kind === 'native' ? W.video.volume : (P.ok() ? W.yt.getVolume() / 100 : 1);
    if (W.kind === 'native') { W.video.volume = v; W.video.muted = v === 0; }
    else if (P.ok()) { W.yt.setVolume(v * 100); v > 0 ? W.yt.unMute() : W.yt.mute(); }
  },
  muted() { return W.kind === 'native' ? (W.video.muted || W.video.volume === 0) : (P.ok() && W.yt.isMuted()); },
  setMuted(m) { if (W.kind === 'native') W.video.muted = m; else if (P.ok()) m ? W.yt.mute() : W.yt.unMute(); },
  rate(r) {
    if (r === undefined) return W.kind === 'native' ? W.video.playbackRate : (P.ok() ? W.yt.getPlaybackRate() : 1);
    if (W.kind === 'native') W.video.playbackRate = r; else if (P.ok()) W.yt.setPlaybackRate(r);
  },
};

function openWatch(id, push = true) {
  const item = allItems.find(i => i.id === id);
  if (!item) return;
  track('play', id);
  savePos();
  teardownPlayer();
  W.item = item;
  const w = $('watch');
  w.classList.add('open');
  w.setAttribute('aria-hidden', 'false');
  w.classList.toggle('theater', store('akpol_theater', false));
  w.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  // Pindah pelajaran mengganti entri riwayat yang sama, jadi "Kembali" selalu keluar dari pemutar
  const h = '#v=' + encodeURIComponent(id);
  if (push && location.hash !== h) {
    if (/^#v=/.test(location.hash)) history.replaceState({ v: id }, '', h); else history.pushState({ v: id }, '', h);
  }
  document.title = vTitle(item) + ' — Bahan Pelajaran';
  $('wBackLabel').textContent = 'Kembali ke ' + (currentView === 'videos' ? 'daftar kursus' : item.folder_id ? folderPathName(item.folder_id).split(' › ').pop() : 'materi');

  $('wTitle').textContent = vTitle(item);
  $('pTitle').textContent = vTitle(item);
  $('wFolder').textContent = folderPathName(item.folder_id);
  $('wDescMeta').innerHTML = `<b>Diupload ${fmtDate(item.created_at)}</b>${item.size ? ' · ' + fmtSize(item.size) : ''} · ${isYoutube(item) ? 'Sumber: YouTube' : SERVER ? 'Disimpan di server Bahan Pelajaran' : 'Disimpan di Google Drive'}`;
  $('wDlLabel').textContent = isYoutube(item) ? 'Buka di YouTube' : 'Download';
  $('wDl').onclick = isYoutube(item) ? () => window.open(item.url, '_blank', 'noopener') : () => downloadItem(item.id);
  $('wAuto').classList.toggle('on', autoplayOn());
  $('autoplayButton').setAttribute('aria-checked', String(autoplayOn()));
  renderUpnext();

  if (isYoutube(item)) loadYT(item); else loadNative(item);
  setTimeout(() => $('player').focus({ preventScroll: true }), 50);
}

function closeWatch(fromPop = false) {
  if (!$('watch').classList.contains('open')) return;
  // Tombol kembali di halaman: mundur satu langkah riwayat (hashchange lalu menutup pemutar).
  // Jika video dibuka langsung dari link, tidak ada langkah sebelumnya → bersihkan alamat saja.
  if (!fromPop && /^#v=/.test(location.hash) && !W.deepLink) { history.back(); return; }
  const last = W.item;
  savePos();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  teardownPlayer();
  W.item = null;
  $('watch').classList.remove('open');
  $('watch').setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  document.title = currentView === 'videos' ? 'Kursus — Bahan Pelajaran' : 'Bahan Pelajaran — Ruang belajar taruna';
  if (!fromPop) {
    W.deepLink = false;
    // dibuka dari link langsung: tampilkan folder tempat video itu berada
    if (currentView === 'files' && last && last.folder_id && !currentPath.length) currentPath = pathTo(last.folder_id);
    history.replaceState(null, '', folderUrl(currentFolderId()));
    renderBreadcrumb(); renderStats();
  }
  renderFiles(); // perbarui progres dan "Lanjutkan belajar"
}

function teardownPlayer() {
  clearTimeout(W.endTimer); clearTimeout(W.fallbackTimer); clearTimeout(W.idleTimer); clearInterval(W.ytTimer); clearTimeout(W.stallTimer);
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  if (W.yt && W.yt.destroy) { try { W.yt.destroy(); } catch (e) {} }
  if (W.hls) { try { W.hls.destroy(); } catch (e) {} W.hls = null; }
  W.levels = []; W.level = -1;
  if (W.video) { W.video.pause(); W.video.removeAttribute('src'); W.video.load(); }
  const pl = $('player');
  pl.querySelectorAll('video, iframe, #ytHost, .p-fallback, .p-msg').forEach(el => el.remove());
  $('pEnd').classList.remove('open');
  $('pMenu').classList.remove('open');
  W.video = null; W.yt = null; W.kind = null;
}

function savePos() {
  if (!W.item || !(W.kind === 'native' || W.kind === 'yt')) return;
  const d = P.dur(), t = P.time();
  if (d) setPos(W.item.id, t, d);
}

// ——— Video Drive: pemutar sendiri ———
// ——— Kualitas video (720p / 360p) ———
function driveStream(id) { return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`; }
function hasLow(item) { return !!(item && item.variants && item.variants['360']); }
function slowNet() {
  const c = navigator.connection;
  return !!c && (c.saveData || /(^|-)2g|3g/.test(c.effectiveType || '') || (c.downlink && c.downlink < 1.5));
}
// 'auto' memilih otomatis; turun ke 360p bila video sering tersendat
function pickQuality(item) {
  if (!hasLow(item)) return 'hd';
  const pref = store('akpol_quality', 'auto');
  if (pref !== 'auto') return pref;
  return slowNet() ? '360' : 'hd';
}
function qualityLabel(q) { return q === '360' ? '360p' : 'HD (720p)'; }
function switchQuality(q, reason) {
  const v = W.video, item = W.item;
  if (!v || !item || W.quality === q || (q === '360' && !hasLow(item))) return;
  const t = v.currentTime, wasPlaying = !v.paused, rate = v.playbackRate;
  W.quality = q; W.switching = true; W.stalls = [];
  v.src = driveStream(q === '360' ? item.variants['360'] : item.drive_id);
  v.addEventListener('loadedmetadata', () => {
    v.currentTime = t; v.playbackRate = rate;
    if (wasPlaying) v.play().catch(() => {});
    W.switching = false;
  }, { once: true });
  pToast(reason || ('Kualitas: ' + qualityLabel(q)));
  updateSpeedBadge();
}
function setQualityPref(pref) {
  storeSet('akpol_quality', pref);
  W.qualityMode = pref;
  switchQuality(pref === 'auto' ? (slowNet() ? '360' : W.quality) : pref);
  if (pref === 'auto') pToast('Kualitas: Otomatis');
}
// Deteksi tersendat (mode otomatis): 1× macet > 2.5 dtk atau 2× dalam 30 dtk → 360p
function onStall() {
  if (SERVER) return; // server: hls.js memilih kualitas sendiri berdasarkan kecepatan internet
  const v = W.video;
  if (!v || W.switching || W.seekingNow || W.quality !== 'hd' || W.qualityMode !== 'auto' || !hasLow(W.item) || v.currentTime < 0.5) return;
  const now = Date.now();
  W.stalls = (W.stalls || []).filter(t => now - t < 30000).concat(now);
  const downgrade = () => switchQuality('360', 'Koneksi lambat — kualitas diturunkan ke 360p agar lancar');
  if (W.stalls.length >= 2) return downgrade();
  clearTimeout(W.stallTimer);
  W.stallTimer = setTimeout(() => { if (W.video === v && v.readyState < 3 && !v.paused) downgrade(); }, 2500);
}

function loadNative(item) {
  const pl = $('player');
  pl.className = 'player loading';
  const v = document.createElement('video');
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.preload = 'auto';
  W.stalls = []; W.switching = false;
  if (SERVER) {
    W.qualityMode = store('akpol_q', 'auto');
    attachServerSource(v, item);
  } else {
    W.qualityMode = hasLow(item) ? store('akpol_quality', 'auto') : 'hd';
    W.quality = pickQuality(item);
    v.src = driveStream(W.quality === '360' ? item.variants['360'] : item.drive_id);
  }
  v.volume = store('akpol_vol', 1);
  v.muted = store('akpol_muted', false);
  pl.prepend(v);
  W.video = v; W.kind = 'native';
  v.playbackRate = store('akpol_rate', 1);
  // Abaikan event dari video sebelumnya yang sudah ditutup
  const on = (ev, fn) => v.addEventListener(ev, e => { if (W.video === v) fn(e); });
  updateSpeedBadge();

  on('loadedmetadata', () => {
    clearTimeout(W.fallbackTimer);
    if (W.switching) return;
    const p = getPos(item.id);
    if (p && p.t > 5 && p.t < v.duration - 10) { v.currentTime = p.t; pToast('Melanjutkan dari ' + fmtTime(p.t)); }
    v.playbackRate = store('akpol_rate', 1);
    updateProgress();
  });
  on('play', () => { updatePlayBtn(); wake(); });
  on('pause', () => { updatePlayBtn(); wake(); savePos(); });
  on('waiting', () => { pl.classList.add('loading'); onStall(); });
  on('seeking', () => { W.seekingNow = true; });
  on('seeked', () => { W.seekingNow = false; });
  ['playing', 'canplay', 'seeked'].forEach(ev => on(ev, () => pl.classList.remove('loading')));
  on('timeupdate', () => {
    if (!W.drag) updateProgress();
    if (Date.now() - W.saveAt > 2000) { W.saveAt = Date.now(); savePos(); }
  });
  on('progress', updateBuffered);
  on('volumechange', () => { updateVolUI(); storeSet('akpol_vol', v.volume); storeSet('akpol_muted', v.muted); });
  on('ratechange', updateSpeedBadge);
  on('ended', onEnded);
  // File tidak bisa diputar langsung (mis. format tidak didukung browser / belum diproses) → pemutar Google Drive
  if (SERVER) on('error', () => { if (!W.hls) serverPlayError(item); });
  else {
    on('error', () => fallbackDrive(item));
    W.fallbackTimer = setTimeout(() => { if (W.video === v && v.readyState < 1) fallbackDrive(item); }, 15000);
  }

  updatePlayBtn(); updateVolUI(); updateFsBtn();
  $('pPip').style.display = document.pictureInPictureEnabled ? '' : 'none';
  v.play().catch(() => { updatePlayBtn(); pl.classList.remove('loading'); });
}

// ——— Video dari server sendiri: HLS adaptif (1080p/720p/480p/360p) seperti YouTube ———
// hls.js di Chrome/Firefox/Android; HLS bawaan di iPhone/Safari; file asli selama video masih diproses.
function levelHeight(l) { return Math.min(l.width || l.height || 0, l.height || l.width || 0); }
async function attachServerSource(v, item) {
  W.levels = []; W.level = -1;
  if (!item.hls) { v.src = item.src; watchStart(v, item); return; } // masih diproses → putar file asli jika browser bisa
  try { await loadScript(HLS_JS); } catch (e) { /* tanpa hls.js: coba HLS bawaan */ }
  if (W.video !== v) return;
  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 30, backBufferLength: 60, startFragPrefetch: true });
    W.hls = hls;
    let netErrors = 0, mediaErrors = 0;
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (W.hls !== hls) return;
      W.levels = hls.levels.map((l, i) => ({ i, h: levelHeight(l) }));
      const pref = W.qualityMode;
      if (pref !== 'auto') {
        const pick = W.levels.filter(l => l.h <= Number(pref)).sort((a, b) => b.h - a.h)[0] || W.levels[0];
        if (pick) { hls.startLevel = pick.i; hls.currentLevel = pick.i; }
      }
      updateSpeedBadge();
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, (e, d) => { if (W.hls !== hls) return; W.level = d.level; updateSpeedBadge(); if ($('pMenu').classList.contains('open') && W.menuPage === 'quality') showMenu('quality'); });
    hls.on(Hls.Events.FRAG_LOADED, () => { netErrors = 0; });
    hls.on(Hls.Events.ERROR, (e, d) => {
      if (W.hls !== hls || !d.fatal) return;
      if (d.type === Hls.ErrorTypes.NETWORK_ERROR && netErrors++ < 5) { setTimeout(() => W.hls === hls && hls.startLoad(), 1000 * netErrors); return; }
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaErrors++ < 2) { if (mediaErrors === 2) hls.swapAudioCodec(); hls.recoverMediaError(); return; }
      console.warn('HLS gagal, memakai file asli:', d);
      hls.destroy(); W.hls = null; W.levels = [];
      v.src = item.src;
    });
    hls.loadSource(item.hls);
    hls.attachMedia(v);
  } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
    v.src = item.hls; // iPhone / Safari: kualitas dipilih otomatis oleh sistem
  } else {
    v.src = item.src;
  }
  watchStart(v, item);
  v.play().catch(() => { updatePlayBtn(); $('player').classList.remove('loading'); });
}
// Jangan berputar selamanya: bila setelah 20 detik belum ada gambar, jelaskan sebabnya (diproses / gagal / tidak bisa diputar)
function watchStart(v, item) {
  clearTimeout(W.fallbackTimer);
  W.fallbackTimer = setTimeout(() => { if (W.video === v && v.readyState < 2) serverPlayError(item); }, 20000);
}
function serverPlayError(item) {
  if (W.item !== item) return;
  const pl = $('player');
  pl.classList.remove('loading');
  pl.querySelector('.p-msg')?.remove();
  const [pose, msg] = item.status === 'processing'
    ? ['run', `Video sedang diproses server agar lancar diputar${item.progress ? ' (' + item.progress + '%)' : ''}.<br>Coba lagi beberapa menit lagi.`]
    : item.status === 'failed'
      ? ['cry', 'Video ini gagal diproses dan formatnya tidak bisa diputar di browser.<br>Silakan download untuk menonton.']
      : ['tired', 'Video tidak bisa diputar. Periksa koneksi lalu coba lagi.'];
  pl.insertAdjacentHTML('beforeend', `<div class="p-msg"><div>${kentung(pose, 110, 'k-pop')}<p>${msg}</p></div></div>`);
}
function serverQualityLabel(h) { return h ? h + 'p' : 'Otomatis'; }
function curServerHeight() {
  if (W.hls && W.level >= 0 && W.levels[W.level]) return W.levels[W.level].h;
  const v = W.video;
  return v && v.videoHeight ? Math.min(v.videoWidth, v.videoHeight) : 0;
}
function setServerQuality(pref) {
  storeSet('akpol_q', pref);
  W.qualityMode = pref;
  if (!W.hls) return;
  if (pref === 'auto') { W.hls.currentLevel = -1; pToast('Kualitas: Otomatis'); return; }
  const l = W.levels.find(x => x.h === Number(pref));
  if (l) { W.hls.currentLevel = l.i; pToast('Kualitas: ' + serverQualityLabel(l.h)); }
}

function fallbackDrive(item) {
  if (W.item !== item || W.kind === 'drive') return;
  teardownPlayer();
  W.item = item; W.kind = 'drive';
  const pl = $('player');
  pl.className = 'player is-drive';
  pl.insertAdjacentHTML('afterbegin', `<iframe src="${previewUrl(item)}" allow="autoplay; fullscreen" allowfullscreen></iframe>`);
  pl.insertAdjacentHTML('beforeend', `<div class="p-fallback">Memakai pemutar Google Drive. Video baru perlu beberapa menit diproses.</div>`);
  setTimeout(() => pl.querySelector('.p-fallback')?.remove(), 8000);
}

// ——— YouTube ———
let ytApiPromise = null;
function loadYTApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { ytApiPromise = null; reject(); };
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('timeout')), 7000);
  });
  return ytApiPromise;
}

function loadYT(item) {
  const pl = $('player');
  pl.className = 'player is-yt';
  const host = document.createElement('div');
  host.id = 'ytHost';
  pl.prepend(host);
  W.kind = 'yt';
  const p = getPos(item.id);
  const start = p && p.t > 5 && p.t < p.d - 10 ? Math.floor(p.t) : 0;
  loadYTApi().then(() => {
    if (W.item !== item) return;
    W.yt = new YT.Player('ytHost', {
      host: 'https://www.youtube-nocookie.com',
      videoId: ytId(item),
      playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1, start },
      events: {
        onReady: e => { e.target.setPlaybackRate(store('akpol_rate', 1)); e.target.playVideo(); },
        onStateChange: e => { if (e.data === 0) onEnded(); },
      },
    });
    W.ytTimer = setInterval(savePos, 3000);
  }).catch(() => {
    if (W.item !== item) return;
    // YouTube tidak bisa dijangkau (mis. diblokir di WiFi AKPOL) → beri penjelasan, bukan layar rusak
    const end = $('pEnd');
    const next = upNextQueue()[0];
    end.innerHTML = `
      ${kentung('please', 104, 'k-pop')}
      <div class="pe-title">Video YouTube tidak bisa diputar di jaringan ini</div>
      <div class="pe-label" style="max-width:440px;line-height:1.5">YouTube diblokir di jaringan ini (mis. WiFi AKPOL). Putar video ini dengan data seluler,
        atau minta pengunggah mengupload <b>file videonya</b> langsung ke web ini.</div>
      <div class="pe-acts">
        <button class="btn ghost" onclick="openWatch('${item.id}', false)">Coba lagi</button>
        ${next ? `<button class="btn gold" onclick="playNext()">Video berikutnya</button>` : ''}
      </div>`;
    end.classList.add('open');
  });
}

// ——— Antrean "Berikutnya" ———
function upNextQueue() {
  if (!W.item) return [];
  const lessons = courseLessons(W.item.folder_id);
  return lessons.slice(lessons.findIndex(item => item.id === W.item.id) + 1);
}

function renderUpnext() {
  if (!W.item) return;
  const lessons = courseLessons(W.item.folder_id);
  const index = lessons.findIndex(item => item.id === W.item.id);
  const done = lessons.filter(item => lessonComplete(item.id)).length;
  const all = done === lessons.length;
  $('courseProgress').textContent = all ? 'Semua pelajaran selesai. Mantap!' : done + ' dari ' + lessons.length + ' pelajaran selesai';
  $('courseProgressBar').style.width = (lessons.length ? done / lessons.length * 100 : 0) + '%';
  $('courseMood').innerHTML = kentung(all ? 'cool' : done ? 'run' : 'fight', 58);
  $('lessonPosition').textContent = courseName(W.item.folder_id) + ' · Pelajaran ' + (index + 1) + ' dari ' + lessons.length;
  $('completeLesson').textContent = lessonComplete(W.item.id) ? '✓ Selesai (batalkan)' : 'Tandai selesai';
  $('completeLesson').classList.toggle('is-done', lessonComplete(W.item.id));
  $('completeLesson').setAttribute('aria-pressed', String(lessonComplete(W.item.id)));
  $('previousLesson').disabled = index === 0;
  $('nextLesson').disabled = index === lessons.length - 1;
  $('wUpnext').innerHTML = lessons.map((item, i) => `<button class="lesson-row ${item.id === W.item.id ? 'selected' : ''} ${lessonComplete(item.id) ? 'done' : ''}" onclick="openWatch('${item.id}')" ${item.id === W.item.id ? 'aria-current="step"' : ''}><span class="lesson-number">${lessonComplete(item.id) ? '✓' : i + 1}</span><span><strong>${esc(vTitle(item))}</strong><small>${item.id === W.item.id ? 'Sedang dipelajari' : lessonComplete(item.id) ? 'Selesai' : item.duration ? fmtTime(item.duration) : 'Belum selesai'}</small></span></button>`).join('');
  $('pNext').style.display = index < lessons.length - 1 ? '' : 'none';
}

function playNext() { const n = upNextQueue()[0]; if (n) openWatch(n.id); }

function onEnded() {
  if (!W.item) return;
  const d = P.dur();
  if (d) setPos(W.item.id, d, d);
  updatePlayBtn();
  // Menonton sampai habis = pelajaran selesai (bisa dibatalkan lewat tombol "Selesai")
  if (!lessonComplete(W.item.id)) { setLessonComplete(W.item.id, true); renderUpnext(); }
  const next = upNextQueue()[0];
  const end = $('pEnd');
  if (!next) { // pelajaran terakhir: rayakan hanya jika semua pelajaran memang sudah selesai
    const lessons = courseLessons(W.item.folder_id);
    const left = lessons.filter(l => !lessonComplete(l.id));
    const many = lessons.length > 1;
    const [pose, title, text] = left.length
      ? ['point', 'Pelajaran terakhir selesai!', `Masih ada ${left.length} pelajaran yang belum selesai.`]
      : many ? ['cool', 'Mantap, kursus tuntas!', 'Semua pelajaran di kursus ini sudah selesai.']
      : ['thumbs', 'Selesai ditonton!', 'Pelajaran ini sudah ditandai selesai.'];
    end.innerHTML = `
      ${kentung(pose, 112, 'k-pop')}
      <div class="pe-title">${title}</div>
      <div class="pe-label">${text}</div>
      <div class="pe-acts"><button class="btn ghost" onclick="replayLesson()">Tonton ulang</button>${left.length
        ? `<button class="btn gold" onclick="openWatch('${left[0].id}')">Lanjut ke yang belum</button>`
        : '<button class="btn gold" onclick="closeWatch()">Kembali</button>'}</div>`;
    end.classList.add('open');
    return;
  }
  if (!autoplayOn()) { if (W.kind === 'native') { $('pCenter').innerHTML = ICON.replay; $('pCenter').className = 'p-center show'; } return; }
  let n = 5;
  end.innerHTML = `
    <div class="pe-label">Berikutnya dalam <span class="p-end-ring" id="peCount">${n}</span></div>
    <img src="${videoThumb(next, 640)}" alt="" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">
    <div class="pe-title">${esc(vTitle(next))}</div>
    <div class="pe-acts"><button class="btn ghost" onclick="cancelAutoNext()">Batal</button><button class="btn gold" onclick="playNext()">Putar sekarang</button></div>`;
  end.classList.add('open');
  const tick = () => {
    n--;
    if (n <= 0) return playNext();
    const c = $('peCount'); if (c) c.textContent = n;
    W.endTimer = setTimeout(tick, 1000);
  };
  W.endTimer = setTimeout(tick, 1000);
}
function replayLesson() {
  $('pEnd').classList.remove('open');
  P.seek(0);
  P.play();
}
function cancelAutoNext() {
  clearTimeout(W.endTimer);
  $('pEnd').classList.remove('open');
  if (W.kind === 'native') { $('pCenter').innerHTML = ICON.replay; $('pCenter').className = 'p-center show'; }
}
function toggleAutoplay() {
  const on = !autoplayOn();
  storeSet('akpol_autoplay', on);
  $('wAuto').classList.toggle('on', on);
  $('autoplayButton').setAttribute('aria-checked', String(on));
  pToast('Putar otomatis ' + (on ? 'aktif' : 'nonaktif'));
}

// ——— Kontrol ———
function togglePlay() {
  if (!P.ok()) return;
  if ($('pEnd').classList.contains('open')) cancelAutoNext();
  const willPlay = P.paused();
  if (W.kind === 'native' && willPlay && W.video.ended) W.video.currentTime = 0;
  willPlay ? P.play() : P.pause();
  flashCenter(willPlay ? ICON.play : ICON.pause);
}
function flashCenter(svg) {
  const c = $('pCenter');
  c.innerHTML = svg;
  c.className = 'p-center';
  void c.offsetWidth;
  c.className = 'p-center flash';
}
function seekBy(s) {
  if (!P.ok()) return;
  P.seek(P.time() + s);
  const el = s < 0 ? $('pSeekL') : $('pSeekR');
  el.querySelector('span').textContent = Math.abs(s) + ' detik';
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  updateProgress();
  wake();
}
function updatePlayBtn() {
  if (W.kind !== 'native') return;
  const v = W.video;
  $('pPlay').innerHTML = v.ended ? ICON.replay : v.paused ? ICON.play : ICON.pause;
  $('pPlay').dataset.tip = v.paused ? 'Putar (k)' : 'Jeda (k)';
  if (!v.paused) $('pCenter').className = 'p-center';
}
function updateProgress() {
  if (W.kind !== 'native') return;
  const d = P.dur(), t = P.time();
  const pct = d ? t / d * 100 : 0;
  $('pPlayed').style.width = pct + '%';
  $('pKnob').style.left = pct + '%';
  $('pCur').textContent = fmtTime(t);
  $('pDur').textContent = fmtTime(d);
  updateBuffered();
}
function updateBuffered() {
  const v = W.video;
  if (!v || !v.duration) return;
  let end = 0;
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5) end = Math.max(end, v.buffered.end(i));
  $('pBuf').style.width = (end / v.duration * 100) + '%';
}
function updateVolUI() {
  if (W.kind !== 'native') return;
  const m = P.muted(), v = P.vol();
  $('pMute').innerHTML = m ? ICON.mute : v < 0.5 ? ICON.volLow : ICON.vol;
  $('pMute').dataset.tip = m ? 'Bunyikan (m)' : 'Bisukan (m)';
  $('pVol').value = m ? 0 : v;
}
function updateSpeedBadge() {
  const r = P.rate();
  const b = $('pSpeedBadge');
  const hd = W.kind === 'native' && (SERVER ? curServerHeight() >= 720 : hasLow(W.item) && W.quality === 'hd');
  b.textContent = r !== 1 ? r + 'x' : 'HD';
  b.style.display = r !== 1 || hd ? 'block' : 'none';
}
function isFs() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function updateFsBtn() {
  $('pFs').innerHTML = isFs() ? ICON.fsExit : ICON.fs;
  $('pFs').dataset.tip = isFs() ? 'Keluar layar penuh (f)' : 'Layar penuh (f)';
  $('player').classList.toggle('fs', isFs());
}
function toggleFs() {
  const pl = $('player');
  if (isFs()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
  if (pl.requestFullscreen) pl.requestFullscreen().then(() => { screen.orientation?.lock?.('landscape').catch(() => {}); }).catch(() => {});
  else if (pl.webkitRequestFullscreen) pl.webkitRequestFullscreen();
  else if (W.video && W.video.webkitEnterFullscreen) W.video.webkitEnterFullscreen(); // iPhone
}
function toggleTheater() {
  const on = !$('watch').classList.contains('theater');
  $('watch').classList.toggle('theater', on);
  storeSet('akpol_theater', on);
}
function togglePip() {
  if (W.kind !== 'native' || !document.pictureInPictureEnabled) return;
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  else W.video.requestPictureInPicture().catch(() => {});
}
function setRate(r) {
  P.rate(r);
  storeSet('akpol_rate', r);
  updateSpeedBadge();
  pToast(r === 1 ? 'Normal' : r + 'x');
}
function toggleSpeedMenu() {
  const m = $('pMenu');
  if (m.classList.contains('open')) { m.classList.remove('open'); return; }
  showMenu('main');
}
function showMenu(page) {
  const m = $('pMenu'), cur = P.rate();
  W.menuPage = page;
  const close = "$('pMenu').classList.remove('open')";
  const rateLbl = cur === 1 ? 'Normal' : cur + 'x';
  if (page === 'speed') {
    m.innerHTML = `<button class="p-menu-back" onclick="showMenu('main')">‹ Kecepatan pemutaran</button>` + SPEEDS.map(r =>
      `<button onclick="setRate(${r});${close}"><span class="chk">${r === cur ? '✓' : ''}</span>${r === 1 ? 'Normal' : r}</button>`).join('');
  } else if (page === 'quality' && SERVER) {
    const mode = String(W.qualityMode);
    const opt = (val, label) => `<button onclick="setServerQuality('${val}');${close}"><span class="chk">${mode === String(val) ? '✓' : ''}</span>${label}</button>`;
    m.innerHTML = `<button class="p-menu-back" onclick="showMenu('main')">‹ Kualitas</button>` +
      [...W.levels].sort((a, b) => b.h - a.h).map(l => opt(l.h, serverQualityLabel(l.h) + (l.h >= 720 ? ' <sup class="hd-sup">HD</sup>' : ''))).join('') +
      opt('auto', `Otomatis <span class="p-menu-val">(${serverQualityLabel(curServerHeight()) })</span>`);
  } else if (page === 'quality') {
    const mode = W.qualityMode;
    const opt = (val, label) => `<button onclick="setQualityPref('${val}');${close}"><span class="chk">${mode === val ? '✓' : ''}</span>${label}</button>`;
    m.innerHTML = `<button class="p-menu-back" onclick="showMenu('main')">‹ Kualitas</button>` +
      opt('hd', '720p <sup class="hd-sup">HD</sup>') + opt('360', '360p') +
      opt('auto', `Otomatis <span class="p-menu-val">(${W.quality === '360' ? '360p' : '720p'})</span>`);
  } else {
    const sq = SERVER && W.levels.length > 1
      ? `<button onclick="showMenu('quality')"><span class="p-menu-ic">🎚</span>Kualitas<span class="p-menu-val">${W.qualityMode === 'auto' ? 'Otomatis (' + serverQualityLabel(curServerHeight()) + ')' : serverQualityLabel(Number(W.qualityMode))} ›</span></button>` : '';
    const q = SERVER ? sq : hasLow(W.item)
      ? `<button onclick="showMenu('quality')"><span class="p-menu-ic">🎚</span>Kualitas<span class="p-menu-val">${W.qualityMode === 'auto' ? 'Otomatis (' + (W.quality === '360' ? '360p' : '720p') + ')' : (W.quality === '360' ? '360p' : '720p')} ›</span></button>` : '';
    m.innerHTML = q + `<button onclick="showMenu('speed')"><span class="p-menu-ic">⏱</span>Kecepatan<span class="p-menu-val">${rateLbl} ›</span></button>`;
  }
  m.classList.add('open');
  wake();
}
let pToastTimer;
function pToast(msg) {
  const t = $('pToast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(pToastTimer);
  pToastTimer = setTimeout(() => t.classList.remove('show'), 1200);
}
function wake() {
  const pl = $('player');
  pl.classList.remove('idle', 'hide-cursor');
  clearTimeout(W.idleTimer);
  W.idleTimer = setTimeout(() => {
    if (W.kind === 'native' && !P.paused() && !W.drag && !$('pMenu').classList.contains('open')) pl.classList.add('idle', 'hide-cursor');
  }, 2500);
}
function shareVideo() {
  if (!W.item) return;
  const url = location.origin + location.pathname + '?page=courses#v=' + encodeURIComponent(W.item.id);
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { navigator.share({ title: W.item.name, url }).catch(() => {}); return; }
  (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(
    () => toast('Link video disalin'),
    () => prompt('Salin link video:', url));
}

function initWatch() {
  const pl = $('player'), prog = $('pProg');
  $('pPlay').onclick = togglePlay;
  $('pNext').onclick = playNext;
  $('pMute').onclick = () => P.setMuted(!P.muted());
  $('pVol').oninput = e => P.vol(Number(e.target.value));
  $('pSettings').onclick = toggleSpeedMenu;
  $('pMenu').addEventListener('click', e => e.stopPropagation()); // submenu tidak menutup menu
  $('pPip').onclick = togglePip;
  $('pTheater').onclick = toggleTheater;
  $('pFs').onclick = toggleFs;
  document.addEventListener('fullscreenchange', updateFsBtn);
  document.addEventListener('webkitfullscreenchange', updateFsBtn);

  pl.addEventListener('mousemove', wake);
  pl.addEventListener('pointerdown', e => { W.ptype = e.pointerType; });
  pl.addEventListener('click', e => {
    if (W.kind !== 'native' || e.target.closest('.p-controls, .p-menu, .p-end')) return;
    if ($('pMenu').classList.contains('open')) { $('pMenu').classList.remove('open'); return; }
    const r = pl.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, now = Date.now();
    if (W.ptype === 'touch') {
      // HP: ketuk 2× kiri/kanan = mundur/maju 10 dtk, ketuk 1× = tampilkan/sembunyikan kontrol
      if (now - W.lastTap < 300 && (x < 0.35 || x > 0.65)) { clearTimeout(W.clickTimer); W.lastTap = now; seekBy(x < 0.5 ? -10 : 10); return; }
      W.lastTap = now;
      clearTimeout(W.clickTimer);
      W.clickTimer = setTimeout(() => {
        if (P.paused()) togglePlay();
        else if (pl.classList.contains('idle')) wake();
        else togglePlay();
      }, 300);
      return;
    }
    clearTimeout(W.clickTimer);
    W.clickTimer = setTimeout(togglePlay, 200);
  });
  pl.addEventListener('dblclick', e => {
    if (W.kind !== 'native' || W.ptype === 'touch' || e.target.closest('.p-controls, .p-menu, .p-end')) return;
    clearTimeout(W.clickTimer);
    toggleFs();
  });

  // Seret progress bar
  const ratio = e => { const r = prog.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const seekTo = e => { const d = P.dur(); if (!d) return; P.seek(ratio(e) * d); const pct = ratio(e) * 100; $('pPlayed').style.width = pct + '%'; $('pKnob').style.left = pct + '%'; $('pCur').textContent = fmtTime(ratio(e) * d); };
  prog.addEventListener('pointerdown', e => { if (W.kind !== 'native') return; prog.setPointerCapture(e.pointerId); W.drag = true; prog.classList.add('drag'); seekTo(e); });
  prog.addEventListener('pointermove', e => {
    const d = P.dur(), x = ratio(e);
    $('pTip').style.left = Math.max(24, Math.min(prog.clientWidth - 24, x * prog.clientWidth)) + 'px';
    $('pTip').textContent = fmtTime(x * d);
    $('pHoverBar').style.width = x * 100 + '%';
    if (W.drag) seekTo(e);
  });
  const endDrag = () => { if (!W.drag) return; W.drag = false; prog.classList.remove('drag'); wake(); };
  prog.addEventListener('pointerup', endDrag);
  prog.addEventListener('pointercancel', endDrag);

  // Pintasan keyboard ala YouTube
  document.addEventListener('keydown', e => {
    if (!$('watch').classList.contains('open')) return;
    if (e.target.matches('input:not([type=range]), textarea, select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape') {
      if (isFs()) return;
      if ($('pMenu').classList.contains('open')) $('pMenu').classList.remove('open'); else closeWatch();
      return;
    }
    if (W.kind === 'drive') return;
    let done = true;
    if (k === ' ' || k === 'k' || k === 'K' && !e.shiftKey) togglePlay();
    else if (k === 'j' || k === 'J') seekBy(-10);
    else if (k === 'l' || k === 'L') seekBy(10);
    else if (k === 'ArrowLeft') seekBy(-5);
    else if (k === 'ArrowRight') seekBy(5);
    else if (k === 'ArrowUp' || k === 'ArrowDown') {
      const v = Math.max(0, Math.min(1, Math.round((P.muted() ? 0 : P.vol()) * 100 + (k === 'ArrowUp' ? 5 : -5)) / 100));
      P.vol(v); pToast(Math.round(v * 100) + '%');
    }
    else if (k === 'm' || k === 'M') { const m = !P.muted(); P.setMuted(m); pToast(m ? 'Dibisukan' : 'Suara aktif'); }
    else if (k === 'f' || k === 'F') toggleFs();
    else if (k === 't' || k === 'T') toggleTheater();
    else if (k === 'i' || k === 'I') togglePip();
    else if (k === 'N' && e.shiftKey) playNext();
    else if (k === '>') { const i = SPEEDS.indexOf(P.rate()); setRate(SPEEDS[Math.min(SPEEDS.length - 1, (i < 0 ? 3 : i) + 1)]); }
    else if (k === '<') { const i = SPEEDS.indexOf(P.rate()); setRate(SPEEDS[Math.max(0, (i < 0 ? 3 : i) - 1)]); }
    else if ((k === '.' || k === ',') && W.kind === 'native' && P.paused()) P.seek(P.time() + (k === '.' ? 1 / 30 : -1 / 30));
    else if (/^[0-9]$/.test(k)) P.seek(P.dur() * Number(k) / 10);
    else if (k === 'Home') P.seek(0);
    else if (k === 'End') P.seek(P.dur());
    else done = false;
    if (done) { e.preventDefault(); wake(); updateProgress(); }
  });

  // Tombol Back browser menutup / membuka video
  window.addEventListener('hashchange', () => {
    const m = location.hash.match(/^#v=(.+)$/);
    if (m && allItems.some(i => i.id === decodeURIComponent(m[1]))) openWatch(decodeURIComponent(m[1]), false);
    else closeWatch(true);
  });
  window.addEventListener('pagehide', savePos);
}
window.addEventListener('beforeunload', event => {
  if (uploading) { event.preventDefault(); event.returnValue = ''; }
});
// ——— Kentung di beranda: sapaan sesuai jam, kata semangat saat diketuk ———
const KENTUNG_LINES = [
  ['salute', 'Siap, laksanakan!'],
  ['thumbs', 'Langkah kecil hari ini, bekal besar untuk mengabdi.'],
  ['study', 'Catat yang penting, tanyakan yang belum paham.'],
  ['fight', 'Satu materi sehari, lama-lama jadi ahli.'],
  ['pushup', 'Belajar dulu, push-up kemudian.'],
  ['drink', 'Sudah minum air? Otak juga butuh cairan.'],
  ['relax', 'Istirahat sebentar boleh, menyerah jangan.'],
  ['cool', 'Tenang, satu-satu. Pelan tapi paham.'],
  ['heart', 'Belajar bareng satu angkatan lebih seru.'],
  ['guitar', 'Selingi belajar dengan hal yang kamu suka.'],
];
function setHeroMood(pose, text) {
  $('heroBustSrc').srcset = 'assets/kentung/' + pose + '.webp';
  const bubble = $('heroBubble');
  bubble.textContent = text;
  for (const el of [bubble, $('heroImg')]) { el.classList.remove('k-pop'); void el.offsetWidth; el.classList.add('k-pop'); }
}
let kentungLine = -1;
function kentungSays() {
  kentungLine = (kentungLine + 1) % KENTUNG_LINES.length;
  setHeroMood(...KENTUNG_LINES[kentungLine]);
}

// ——— Tema terang / gelap / ikut perangkat ———
const THEME_ICON = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 14.6A8.5 8.5 0 0 1 9.4 4a8.5 8.5 0 1 0 10.6 10.6z"/></svg>',
};
const THEME_LABEL = { auto: 'Tema: ikut perangkat', light: 'Tema: terang', dark: 'Tema: gelap' };
function themeMode() { return document.documentElement.dataset.theme || 'auto'; }
function showThemeBtn() {
  const m = themeMode(), b = $('themeBtn');
  b.innerHTML = THEME_ICON[m];
  b.title = THEME_LABEL[m] + ' (ketuk untuk ganti)';
  b.setAttribute('aria-label', THEME_LABEL[m] + ', ketuk untuk ganti');
}
function cycleTheme() {
  const next = { auto: 'dark', dark: 'light', light: 'auto' }[themeMode()];
  if (next === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
  try { if (next === 'auto') localStorage.removeItem('akpol_theme'); else localStorage.setItem('akpol_theme', next); } catch (e) {}
  showThemeBtn();
  toast(THEME_LABEL[next], 'info');
}
showThemeBtn();

// "/" langsung ke kotak pencarian
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.matches('input, textarea, select') || openModalEl() || $('watch').classList.contains('open') || $('viewerOverlay').classList.contains('open')) return;
  e.preventDefault();
  $('searchInput').focus();
});

configurePage();
initWatch();

document.body.classList.add(SERVER ? 'mode-server' : 'mode-drive');
if (SERVER) {
  document.querySelectorAll('[data-srv]').forEach(el => { el.textContent = el.dataset.srv; });
  // pemutar video (± 120 KB terkompresi) hanya disiapkan lebih awal di halaman Kursus / link video;
  // di halaman lain baru dimuat saat video dibuka, supaya halaman cepat tampil di jaringan lambat
  if (currentView === 'videos' || /^#v=/.test(location.hash)) (window.requestIdleCallback || (fn => setTimeout(fn, 1500)))(() => loadScript(HLS_JS).catch(() => {}));
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    // kembali ke tab setelah ditinggal lama → periksa materi baru sekarang juga
    schedulePoll(Date.now() - hiddenAt > 30000 ? 0 : undefined);
  });
} else {
  document.body.classList.add('is-admin');
}
document.querySelectorAll('.compress-chk').forEach(c => c.checked = compressOn());
loadAndRender();
if (SERVER) { setTimeout(helpCheckBadge, 4000); setInterval(helpCheckBadge, 120000); }
if (SERVER && currentView !== 'stats') {
  track('page');
  // "sedang membuka web": kabar singkat tiap 2 menit selama halaman dilihat
  setInterval(() => { if (!document.hidden) track('ping'); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) track('ping'); });
}

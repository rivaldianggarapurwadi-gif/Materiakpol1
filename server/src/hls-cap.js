// Video untuk penonton dari luar kampus (lewat manggalasatya60.com / Tailscale) dibatasi (bawaan maks. 720p),
// supaya upload WiFi server tidak penuh oleh video HD dan halaman tetap cepat. Penonton di WiFi kampus tetap HD.
// Caddy mengarahkan master.m3u8 dari alamat Tailscale ke sini; daftar kualitas di atas batas dibuang.
export const remoteMaxHeight = () => Number(process.env.REMOTE_MAX_HEIGHT || 720);

// master: isi master.m3u8 dari ffmpeg. Selalu menyisakan minimal satu kualitas (yang terendah).
export function capMaster(master, maxH = remoteMaxHeight()) {
  const lines = String(master).split(/\r?\n/);
  const out = [], variants = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const m = l.match(/RESOLUTION=(\d+)x(\d+)/);
      const short = m ? Math.min(Number(m[1]), Number(m[2])) : 0;   // tegak/mendatar: sisi pendek = "480p"
      variants.push({ inf: l, uri: lines[i + 1] || '', short });
      i++;
    } else if (!variants.length) out.push(l);
  }
  if (!variants.length) return master;
  let keep = variants.filter(v => !v.short || v.short <= maxH);
  if (!keep.length) keep = [variants.reduce((a, b) => (b.short < a.short ? b : a))];
  for (const v of keep) out.push(v.inf, v.uri);
  return out.join('\n') + '\n';
}

#!/usr/bin/env bash
# Pasang cache "pintu depan" di VPS manggalasatya60.com (jalankan DI VPS, bukan di server kampus):
#   curl -fsSL https://raw.githubusercontent.com/rivaldianggarapurwadi-gif/Materiakpol1/main/server/vps/setup-cache.sh -o setup-cache.sh
#   sudo bash setup-cache.sh                 # alamat server kampus bawaan: 100.66.161.4:80 (Tailscale)
#   sudo bash setup-cache.sh 100.66.161.4:80
# Yang dilakukan: memasang nginx (hanya mendengar di 127.0.0.1:8080), memasang konfigurasi cache, lalu
# mengarahkan Caddy ke nginx. Caddyfile lama disimpan sebagai /etc/caddy/Caddyfile.sebelum-cache.
# Membatalkan: sudo cp /etc/caddy/Caddyfile.sebelum-cache /etc/caddy/Caddyfile && sudo systemctl reload caddy
set -euo pipefail

UPSTREAM="${1:-100.66.161.4:80}"
DOMAINS="${DOMAINS:-manggalasatya60.com, www.manggalasatya60.com}"
CONF_URL="${CONF_URL:-https://raw.githubusercontent.com/rivaldianggarapurwadi-gif/Materiakpol1/main/server/vps/nginx-cache.conf}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo: sudo bash $0"; exit 1; }
echo "• Server kampus: $UPSTREAM"
curl -fsS -m 15 -o /dev/null "http://$UPSTREAM/config.js" || echo "  ⚠️  Server kampus belum menjawab sekarang — tetap dipasang; cache terisi begitu kampus menjawab."

echo "• Memasang nginx…"
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx >/dev/null
# nginx tidak boleh memakai port 80/443 (milik Caddy)
rm -f /etc/nginx/sites-enabled/default

if [ -f "$HERE/nginx-cache.conf" ]; then cp "$HERE/nginx-cache.conf" /tmp/akpol-cache.conf
else curl -fsSL "$CONF_URL" -o /tmp/akpol-cache.conf; fi

if nginx -V 2>&1 | grep -q -- '--with-http_slice_module'; then
  sed -i 's/^#SLICE#//' /tmp/akpol-cache.conf; echo "• Modul slice ada: file besar disimpan per potongan 1 MB"
else
  sed -i '/^#SLICE#/d' /tmp/akpol-cache.conf; echo "• Modul slice tidak ada: file asli diteruskan tanpa disimpan (video HLS, halaman & gambar tetap disimpan)"
fi
sed -i "s/server UPSTREAM;/server $UPSTREAM;/" /tmp/akpol-cache.conf
install -m 644 /tmp/akpol-cache.conf /etc/nginx/conf.d/akpol-cache.conf
mkdir -p /var/cache/nginx/akpol && chown -R www-data:www-data /var/cache/nginx 2>/dev/null || true
nginx -t
systemctl enable --now nginx >/dev/null
systemctl reload nginx

echo "• Mengarahkan Caddy ke cache…"
[ -f /etc/caddy/Caddyfile.sebelum-cache ] || cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.sebelum-cache
cat > /etc/caddy/Caddyfile <<EOF
$DOMAINS {
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:8080 {
		flush_interval -1
	}
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl reload caddy

sleep 1
echo
echo "Cek (MISS = diambil dari kampus, HIT = dari cache VPS):"
for i in 1 2; do
  curl -s -o /dev/null -w "  halaman: %{http_code}, %{time_total} dtk, " -H "Host: ${DOMAINS%%,*}" http://127.0.0.1:8080/
  curl -sI -H "Host: ${DOMAINS%%,*}" http://127.0.0.1:8080/ | grep -i '^x-cache' | tr -d '\r' || echo
done
echo
echo "Selesai. Buka https://${DOMAINS%%,*} — kunjungan kedua dan seterusnya jauh lebih cepat."
echo "Isi cache dihapus (mis. setelah mengganti tampilan besar-besaran):  sudo rm -rf /var/cache/nginx/akpol/* && sudo systemctl reload nginx"

#!/usr/bin/env bash
# Penjaga WiFi server: tiap 2 menit memeriksa sinyal.
#  - Tidak tersambung              → sambungkan ulang.
#  - Sinyal lemah (< -75 dBm) dan ada access point lain dengan nama WiFi yang sama yang jauh lebih kuat
#                                  → pindah ke access point itu.
#  - Sinyal bagus                  → tidak melakukan apa-apa.
# TIDAK mengunci ke satu access point: bila access point terdekat mati, server tetap tersambung ke yang lain.
#
#   sudo bash wifi-watchdog.sh --install     pasang (berjalan otomatis, juga setelah restart)
#   sudo bash wifi-watchdog.sh --uninstall   lepas
#   journalctl -t wifi-watchdog              lihat apa yang pernah dilakukan
set -uo pipefail

WEAK=${WEAK:--75}        # dBm: lebih lemah dari ini dianggap lemah
BETTER_BY=${BETTER_BY:-12} # access point lain harus lebih kuat sekian dBm baru pindah
COOLDOWN=${COOLDOWN:-600}  # detik minimal antar tindakan, supaya tidak bolak-balik
STATE=${STATE:-/run/wifi-watchdog.last}
IW=${IW:-iw}; WPA_CLI=${WPA_CLI:-wpa_cli}; NETPLAN=${NETPLAN:-netplan}
log() { echo "$*"; command -v systemd-cat >/dev/null && echo "$*" | systemd-cat -t wifi-watchdog || true; }

if [ "${1:-}" = "--install" ]; then
  [ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo"; exit 1; }
  install -m 755 "$(readlink -f "$0")" /usr/local/sbin/wifi-watchdog
  # Kunci access point lama (wifi-pin) dibuang: server boleh memakai access point mana saja
  sh -c "sed -i '/bssid:/d' /etc/netplan/*.yaml" && $NETPLAN generate
  cat > /etc/systemd/system/wifi-watchdog.service <<'EOF'
[Unit]
Description=Penjaga WiFi server Materi AKPOL
After=network.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/wifi-watchdog
EOF
  cat > /etc/systemd/system/wifi-watchdog.timer <<'EOF'
[Unit]
Description=Periksa WiFi server tiap 2 menit
[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload && systemctl enable --now wifi-watchdog.timer
  rm -f /tmp/wifi-pin.sh
  echo "Penjaga WiFi terpasang. Pemeriksaan pertama:"; /usr/local/sbin/wifi-watchdog
  exit 0
fi
if [ "${1:-}" = "--uninstall" ]; then
  [ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo"; exit 1; }
  systemctl disable --now wifi-watchdog.timer 2>/dev/null
  rm -f /etc/systemd/system/wifi-watchdog.{service,timer} /usr/local/sbin/wifi-watchdog
  systemctl daemon-reload; echo "Penjaga WiFi dilepas."; exit 0
fi

IF=${WIFI_IF:-$($IW dev | awk '/Interface/{print $2; exit}')}
[ -n "$IF" ] || { log "tidak ada kartu WiFi"; exit 0; }
now=$(date +%s); last=$(cat "$STATE" 2>/dev/null || echo 0)
cooling() { [ $((now - last)) -lt "$COOLDOWN" ]; }
acted() { echo "$now" > "$STATE"; }

reconnect() { # sambung ulang lewat wpa_supplicant; bila tidak bisa, lewat netplan
  if [ -n "${1:-}" ] && $WPA_CLI -i "$IF" roam "$1" 2>/dev/null | grep -q OK; then return 0; fi
  if $WPA_CLI -i "$IF" reassociate 2>/dev/null | grep -q OK; then return 0; fi
  $NETPLAN apply
}

link=$($IW dev "$IF" link 2>/dev/null)
if ! echo "$link" | grep -q '^Connected'; then
  cooling && { echo "tidak tersambung, tunggu jeda"; exit 0; }
  log "tidak tersambung → sambung ulang"; acted; reconnect; exit 0
fi
sig=$(echo "$link" | awk '/signal:/{print int($2); exit}')
cur=$(echo "$link" | awk '/^Connected to/{print tolower($3); exit}')
ssid=$(echo "$link" | sed -n 's/^[[:space:]]*SSID: //p' | head -1)
[ -n "$sig" ] || exit 0
if [ "$sig" -ge "$WEAK" ]; then echo "sinyal $sig dBm di $cur ($ssid): bagus"; exit 0; fi

# Sinyal lemah: cari access point dengan nama WiFi sama yang jauh lebih kuat
best=$($IW dev "$IF" scan 2>/dev/null | awk -v want="$ssid" '
  /^BSS /{b=tolower(substr($2,1,17)); s=""; id=""}
  /signal:/{s=int($2)}
  /^[[:space:]]*SSID: /{sub(/^[[:space:]]*SSID: /,""); if ($0==want && s!="") print s, b}' | sort -k1,1nr | head -1)
bsig=${best%% *}; bbssid=${best##* }
if [ -n "$best" ] && [ "$bbssid" != "$cur" ] && [ "$bsig" -ge $((sig + BETTER_BY)) ]; then
  cooling && { echo "sinyal lemah ($sig dBm), tunggu jeda"; exit 0; }
  log "sinyal lemah $sig dBm di $cur → pindah ke $bbssid ($bsig dBm)"; acted; reconnect "$bbssid"
else
  echo "sinyal lemah $sig dBm, tidak ada access point $ssid yang jauh lebih kuat"
fi

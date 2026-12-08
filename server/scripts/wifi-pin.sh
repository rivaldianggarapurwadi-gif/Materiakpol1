#!/usr/bin/env bash
# Kunci WiFi server ke satu access point (BSSID) yang sinyalnya paling kuat.
# Setelah listrik padam, server bisa tersambung ke access point yang jauh (sinyal lemah → web lambat untuk semua).
#
#   sudo bash wifi-pin.sh DOSEN 1c:28:af:d7:8e:51   kunci ke access point ini
#   sudo bash wifi-pin.sh --undo                     kembalikan pengaturan sebelumnya (pilih access point otomatis)
#
# Aman dijalankan lewat SSH: perubahan dipasang di latar belakang. Bila 45 detik kemudian WiFi tidak tersambung
# ke access point itu atau router tidak bisa di-ping, pengaturan lama otomatis dikembalikan.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Jalankan dengan sudo"; exit 1; }
BACKUP=/root/netplan-sebelum-wifi-pin

if [ "${1:-}" = "--undo" ]; then
  [ -d "$BACKUP" ] || { echo "Tidak ada cadangan di $BACKUP"; exit 1; }
  rm -f /etc/netplan/*.yaml && cp -p "$BACKUP"/*.yaml /etc/netplan/
  systemd-run --quiet --unit "wifi-pin-undo-$(date +%s)" netplan apply
  echo "Pengaturan WiFi lama dikembalikan (koneksi SSH bisa putus sebentar)."
  exit 0
fi

SSID=${1:?Pakai: sudo bash wifi-pin.sh <nama WiFi> <BSSID>}
BSSID=$(echo "${2:?Pakai: sudo bash wifi-pin.sh <nama WiFi> <BSSID>}" | tr A-F a-f)
[[ "$BSSID" =~ ^([0-9a-f]{2}:){5}[0-9a-f]{2}$ ]] || { echo "BSSID tidak valid: $BSSID"; exit 1; }

# Cadangan pengaturan asli (sekali saja, supaya --undo selalu kembali ke yang paling awal)
if [ ! -d "$BACKUP" ]; then mkdir -p "$BACKUP" && cp -p /etc/netplan/*.yaml "$BACKUP"/; fi

IFACE=$(python3 - "$SSID" "$BSSID" <<'PY'
import glob, os, sys, yaml
ssid, bssid = sys.argv[1], sys.argv[2]
found = None
for path in sorted(glob.glob('/etc/netplan/*.yaml')):
    with open(path) as f:
        doc = yaml.safe_load(f) or {}
    wifis = (doc.get('network') or {}).get('wifis') or {}
    changed = False
    for name, conf in wifis.items():
        aps = (conf or {}).get('access-points') or {}
        if ssid in aps:
            ap = aps[ssid] or {}
            ap['bssid'] = bssid
            aps[ssid] = ap
            found, changed = name, True
    if changed:
        with open(path, 'w') as f:
            yaml.safe_dump(doc, f, default_flow_style=False, sort_keys=False)
        os.chmod(path, 0o600)
if not found:
    sys.exit(f'WiFi "{ssid}" tidak ada di /etc/netplan/*.yaml')
print(found)
PY
)
netplan generate || { cp -p "$BACKUP"/*.yaml /etc/netplan/; echo "Pengaturan baru ditolak netplan, dikembalikan."; exit 1; }

# Jangan biarkan cloud-init menimpa pengaturan jaringan saat boot
[ -d /etc/cloud/cloud.cfg.d ] && echo 'network: {config: disabled}' > /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg

systemd-run --quiet --unit "wifi-pin-$(date +%s)" bash -c "
  netplan apply; sleep 45
  gw=\$(ip route | awk '/default/{print \$3; exit}')
  if iw dev $IFACE link | grep -qi '$BSSID' && [ -n \"\$gw\" ] && ping -c 5 -W 2 \"\$gw\" >/dev/null; then
    echo 'wifi-pin: OK, tersambung ke $BSSID' | systemd-cat -t wifi-pin
  else
    rm -f /etc/netplan/*.yaml; cp -p $BACKUP/*.yaml /etc/netplan/; netplan apply
    echo 'wifi-pin: GAGAL, pengaturan lama dikembalikan' | systemd-cat -t wifi-pin
  fi"
echo "WiFi $IFACE dikunci ke \"$SSID\" ($BSSID)."
echo "Koneksi SSH bisa putus sebentar. Tunggu ±1 menit, lalu periksa:"
echo "  iw dev $IFACE link   dan   journalctl -t wifi-pin"

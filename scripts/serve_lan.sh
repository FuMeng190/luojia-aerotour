#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${1:-5173}"
LAN_IP=$(ip -4 -o addr show scope global 2>/dev/null | awk '$2 ~ /^(wl|en|eth)/ {sub(/\/.*/, "", $4); print $4; exit}' || true)
TS_IP=$(ip -4 -o addr show tailscale0 2>/dev/null | awk '{sub(/\/.*/, "", $4); print $4; exit}' || true)

echo "============================================================"
echo "  云游珞珈 · 武汉大学低空文旅数字孪生平台 (跨设备共享)"
echo "============================================================"
echo "  本机访问:     http://127.0.0.1:${PORT}/"
if [[ -n "${LAN_IP}" ]]; then
  echo "  局域网访问:   http://${LAN_IP}:${PORT}/  (同一 Wi-Fi/校园网)"
fi
if [[ -n "${TS_IP}" ]]; then
  echo "  Tailscale:    http://${TS_IP}:${PORT}/  (异地组网直连)"
fi
echo "============================================================"

exec npm run dev -- --host 0.0.0.0 --port "${PORT}"

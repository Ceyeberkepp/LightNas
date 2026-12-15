#!/usr/bin/env bash
# Stage the same reviewed app payload for all supported desktop packages.
set -euo pipefail
[[ $# == 2 && -d "$1/desktop/window" && -d "$2" ]]
source_root=$1
payload=$2
mkdir -p "$payload/"{desktop/window,src,public/assets}
install -m 0644 "$source_root/public/assets/lightnas-logo.png" "$payload/public/assets/"
for file in app-controller nas-create nas-download nas-inventory pairing-client pairing-proof pairing-vault \
  sync-create sync-download-create sync-plan sync-pull-pass sync-review-copy sync-scan sync-state sync-worker; do
  install -m 0644 "$source_root/desktop/$file.mjs" "$payload/desktop/"
done
for file in bridge.mjs index.html main.mjs open-window.mjs preload.cjs smoke.mjs style.css ui.js; do
  install -m 0644 "$source_root/desktop/window/$file" "$payload/desktop/window/"
done
for file in desktop-nas-inventory desktop-inventory-route desktop-read-grant; do
  install -m 0644 "$source_root/src/$file.mjs" "$payload/src/"
done

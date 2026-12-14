#!/usr/bin/env bash
# Offline build of the private, non-production desktop preview.
set -euo pipefail
umask 077

if [[ $# != 2 || ! -f "$1" || -e "$2" || -L "$2" ]]; then
  printf 'Usage: %s electron-v45.7.0-linux-x64.zip NEW-output.tar.gz\n' "$0" >&2
  exit 2
fi
if [[ $(uname -s):$(uname -m) != Linux:x86_64 ]]; then
  echo 'This preview bundle is only for Linux x86-64.' >&2
  exit 2
fi

source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
output_dir=$(cd -- "$(dirname -- "$2")" && pwd -P)
output="$output_dir/$(basename -- "$2")"
work=$(mktemp -d -- "$output_dir/.lightnas-preview.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
product=lightnas-desktop-preview-linux-x64
bundle="$work/$product"

# Verify the private copy that will actually be extracted.
cp -- "$1" "$work/runtime.zip"
expected=12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d
actual=$(sha256sum -- "$work/runtime.zip")
if [[ ${actual%% *} != "$expected" ]]; then
  echo 'Electron archive did not match the pinned upstream SHA-256.' >&2
  exit 1
fi

mkdir -p "$bundle/runtime" "$bundle/app/"{desktop/window,src,public/assets}
unzip -q "$work/runtime.zip" -d "$bundle/runtime"
[[ -x "$bundle/runtime/electron" && -s "$bundle/runtime/LICENSE" && -s "$bundle/runtime/LICENSES.chromium.html" ]]
install -m 0755 "$source_root/desktop/package/launch-linux.sh" "$bundle/LightNAS-Desktop"
install -m 0644 "$source_root/LICENSE" "$bundle/LICENSE.LightNAS"
install -m 0644 "$source_root/desktop/package/PREVIEW.txt" "$bundle/README.txt"
install -m 0644 "$source_root/public/assets/lightnas-logo.png" "$bundle/app/public/assets/"
for file in app-controller nas-create nas-download nas-inventory pairing-client pairing-proof \
  sync-create sync-download-create sync-plan sync-pull-pass sync-scan sync-state sync-worker; do
  install -m 0644 "$source_root/desktop/$file.mjs" "$bundle/app/desktop/"
done
for file in bridge.mjs index.html main.mjs open-window.mjs preload.cjs smoke.mjs style.css ui.js; do
  install -m 0644 "$source_root/desktop/window/$file" "$bundle/app/desktop/window/"
done
for file in desktop-nas-inventory desktop-inventory-route desktop-read-grant; do
  install -m 0644 "$source_root/src/$file.mjs" "$bundle/app/src/"
done

# Publish only a completed archive, exclusively; leave any existing output untouched.
tar -C "$work" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  -czf "$work/bundle.tar.gz" "$product"
chmod 0600 "$work/bundle.tar.gz"
ln -T -- "$work/bundle.tar.gz" "$output"
printf 'Built private preview: %s\n' "$output"

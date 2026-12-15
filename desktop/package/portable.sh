#!/usr/bin/env bash
# Offline build of the private, non-production desktop preview.
set -euo pipefail
umask 077

if [[ $# != 3 || ! -f "$2" || -e "$3" || -L "$3" ]]; then
  printf 'Usage: %s TARGET RUNTIME.zip NEW-OUTPUT\n' "$0" >&2
  exit 2
fi
target=$1
# Source: Electron v45.7.0 SHASUMS256.txt. Only these exact runtime bytes are extracted.
case "$target" in
  linux-x64)   expected=12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d ;;
  win-x64)     expected=911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82 ;;
  win-arm64)   expected=b4756526bc623e05e30449d5b514f7bd80e4b0c9179bffd0ef3898d88b6f3c4f ;;
  mac-x64)     expected=1c1610dd4f2176690ad8b89a4db62f1beef155c05db372bd5c5c4493f5bc3091 ;;
  mac-arm64)   expected=6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3 ;;
  *) echo 'Unknown desktop preview target.' >&2; exit 2 ;;
esac
case "$target:$3" in
  win-*:*.zip|mac-*:*.tar.gz|linux-*:*.tar.gz) ;;
  *) echo 'Use .zip for Windows, or .tar.gz for macOS and Linux.' >&2; exit 2 ;;
esac

source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
output_dir=$(cd -- "$(dirname -- "$3")" && pwd -P)
output="$output_dir/$(basename -- "$3")"
work=$(mktemp -d -- "$output_dir/.lightnas-preview.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
product=lightnas-desktop-preview-$target
bundle="$work/$product"

# Verify the private copy that will actually be extracted.
cp -- "$2" "$work/runtime.zip"
actual=$(sha256sum -- "$work/runtime.zip")
if [[ ${actual%% *} != "$expected" ]]; then
  echo 'Electron archive did not match the pinned upstream SHA-256.' >&2
  exit 1
fi

mkdir -p "$bundle/runtime" "$bundle/app/"{desktop/window,src,public/assets}
if [[ "$target" == win-* ]]; then
  python_bin=$(command -v python || command -v python3)
  "$python_bin" "$source_root/desktop/package/windows-zip.py" unpack-pinned-runtime "$work/runtime.zip" "$bundle/runtime"
else
  unzip -q "$work/runtime.zip" -d "$bundle/runtime"
fi
[[ -s "$bundle/runtime/LICENSE" && -s "$bundle/runtime/LICENSES.chromium.html" ]]
case "$target" in
  linux-*)
    [[ -x "$bundle/runtime/electron" ]]
    install -m 0755 "$source_root/desktop/package/launch-linux.sh" "$bundle/LightNAS-Desktop"
    ;;
  win-*)
    [[ -s "$bundle/runtime/electron.exe" ]]
    awk '{ printf "%s\r\n", $0 }' "$source_root/desktop/package/launch-windows.cmd" > "$bundle/LightNAS-Desktop.cmd"
    ;;
  mac-*)
    [[ -x "$bundle/runtime/Electron.app/Contents/MacOS/Electron" ]]
    install -m 0755 "$source_root/desktop/package/launch-mac.command" "$bundle/LightNAS-Desktop.command"
    ;;
esac
install -m 0644 "$source_root/LICENSE" "$bundle/LICENSE.LightNAS"
install -m 0644 "$source_root/desktop/package/PREVIEW.txt" "$bundle/README.txt"
install -m 0644 "$source_root/public/assets/lightnas-logo.png" "$bundle/app/public/assets/"
for file in app-controller nas-create nas-download nas-inventory pairing-client pairing-proof pairing-vault \
  sync-create sync-download-create sync-plan sync-pull-pass sync-review-copy sync-scan sync-state sync-worker; do
  install -m 0644 "$source_root/desktop/$file.mjs" "$bundle/app/desktop/"
done
for file in bridge.mjs index.html main.mjs open-window.mjs preload.cjs smoke.mjs style.css ui.js; do
  install -m 0644 "$source_root/desktop/window/$file" "$bundle/app/desktop/window/"
done
for file in desktop-nas-inventory desktop-inventory-route desktop-read-grant; do
  install -m 0644 "$source_root/src/$file.mjs" "$bundle/app/src/"
done

# Publish only a completed archive, exclusively; leave any existing output untouched.
archive="$work/bundle"
if [[ "$target" == win-* ]]; then
  archive+=.zip
  "$python_bin" "$source_root/desktop/package/windows-zip.py" pack "$archive" "$bundle"
else
  tar -C "$work" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
    -czf "$archive" "$product"
fi
chmod 0600 "$archive"
if [[ "$target" == win-* ]]; then
  "$python_bin" "$source_root/desktop/package/windows-zip.py" publish "$archive" "$output"
else
  ln -T -- "$archive" "$output"
fi
printf 'Built private preview: %s\n' "$output"

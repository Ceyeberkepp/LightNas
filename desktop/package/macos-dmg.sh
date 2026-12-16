#!/usr/bin/env bash
# Private evaluation build. Ad-hoc signing is not distribution signing.
set -euo pipefail
umask 077

if [[ $# != 3 || ! -f "$2" || -e "$3" || -L "$3" || "$3" != *.dmg ]]; then
  echo "Usage: $0 {x64|arm64} PINNED-RUNTIME.zip NEW-OUTPUT.dmg" >&2
  exit 2
fi
case "$1" in
  x64)   expected=1c1610dd4f2176690ad8b89a4db62f1beef155c05db372bd5c5c4493f5bc3091; machine=x86_64 ;;
  arm64) expected=6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3; machine=arm64 ;;
  *) echo 'Unsupported Mac architecture.' >&2; exit 2 ;;
esac
[[ "$(uname -s)" == Darwin ]] || { echo 'A Mac is required to build a disk image.' >&2; exit 2; }
source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
output_dir=$(cd -- "$(dirname -- "$3")" && pwd -P)
output="$output_dir/$(basename -- "$3")"
work=$(mktemp -d "$output_dir/.lightnas-mac.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT

cp "$2" "$work/runtime.zip"
printf '%s  %s\n' "$expected" "$work/runtime.zip" | shasum -a 256 -c -
ditto -x -k "$work/runtime.zip" "$work/runtime"
mkdir "$work/volume"
product="$work/volume/LightNAS Desktop.app"
ditto "$work/runtime/Electron.app" "$product"
[[ "$(lipo -archs "$product/Contents/MacOS/Electron")" == "$machine" ]]
[[ -s "$work/runtime/LICENSE" && -s "$work/runtime/LICENSES.chromium.html" ]]
payload="$product/Contents/Resources/app"
mkdir "$payload"
bash "$source_root/desktop/package/stage-app.sh" "$source_root" "$payload"
cat >"$payload/package.json" <<'JSON'
{"name":"lightnas-desktop","productName":"LightNAS Desktop","main":"desktop/window/main.mjs","private":true,"version":"0.0.0"}
JSON
install -m 0644 "$source_root/LICENSE" "$work/volume/LICENSE.LightNAS"
install -m 0644 "$work/runtime/LICENSE" "$work/volume/LICENSE.Electron"
install -m 0644 "$work/runtime/LICENSES.chromium.html" "$work/volume/LICENSES.chromium.html"
printf '%s\n' 'Private evaluation build. Not Developer ID signed or notarized.' \
  'Do not change Gatekeeper or use production data to run this build.' >"$work/volume/README.txt"
ln -s /Applications "$work/volume/Applications"

plist="$product/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier live.lightnas.desktop.preview' "$plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName LightNAS Desktop' "$plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleDisplayName LightNAS Desktop' "$plist" ||
  /usr/libexec/PlistBuddy -c 'Add :CFBundleDisplayName string LightNAS Desktop' "$plist"
# The Electron archive can have incomplete distribution signatures on
# nested code. Sign from the inside out and preserve each component's own
# entitlements, never applying parent entitlements to nested binaries.
sign_private() {
  local item=$1
  if codesign --display "$item" >/dev/null 2>&1; then
    codesign --force --sign - --preserve-metadata=entitlements "$item"
  else
    codesign --force --sign - "$item"
  fi
}
frameworks="$product/Contents/Frameworks"
# Sign this nested helper before any enclosing framework executable.
# A depth-first file listing alone does not order sibling entries.
electron_framework="$frameworks/Electron Framework.framework"
shim="$electron_framework/Versions/A/Helpers/app_shim_loader"
if [[ -f "$shim" && ! -L "$shim" ]]; then
  shim_archs=$(lipo -archs "$shim")
  [[ " $shim_archs " == *" $machine "* ]]
  sign_private "$shim"
  codesign --verify --strict "$shim"
fi
# Only sign real Mach-O files. Leave the framework's principal executable
# to the framework bundle step so codesign does not inspect unsigned children.
find "$frameworks" -depth -type f -print0 > "$work/nested-files"
while IFS= read -r -d '' item; do
  case "$item" in
    "$shim"|"$electron_framework"/Versions/*/"Electron Framework") continue ;;
  esac
  kind=$(LC_ALL=C file -b "$item")
  if [[ "$kind" == Mach-O* ]]; then sign_private "$item"; fi
done < "$work/nested-files"
find "$frameworks" -depth -type d \
  \( -name '*.framework' -o -name '*.app' -o -name '*.xpc' \) \
  -print0 > "$work/nested-bundles"
while IFS= read -r -d '' item; do sign_private "$item"; done < "$work/nested-bundles"
sign_private "$product"
codesign --verify --deep --strict "$product"
hdiutil create -quiet -srcfolder "$work/volume" -volname 'LightNAS Desktop' -format UDZO "$work/complete.dmg"
hdiutil verify -quiet "$work/complete.dmg"
chmod 0600 "$work/complete.dmg"
python3 - "$work/complete.dmg" "$output" <<'PY'
import os, sys
os.link(sys.argv[1], sys.argv[2])
PY
printf 'Built private macOS evaluation image: %s\n' "$output"

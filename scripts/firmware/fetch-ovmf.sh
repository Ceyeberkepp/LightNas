#!/usr/bin/env bash
# Install a separately versioned firmware release from the trusted project.
set -euo pipefail
[[ "$EUID" == 0 && "$(uname -m)" == x86_64 ]] || exit 1
directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest=/usr/share/lightnas/firmware/ovmf-x64-202608
# Existing VM firmware is immutable. The runtime checks the installed pair.
if [[ -e "$dest" || -L "$dest" ]]; then
  echo '      Existing LightNAS firmware directory preserved.'
  exit 0
fi
tag=firmware-ovmf-x64-202608
asset=lightnas-ovmf-x64-202608.zip
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --connect-timeout 10 --max-time 30 --max-filesize 1048576 \
  "https://api.github.com/repos/Ceyeberkepp/LightNas/releases/tags/$tag" -o "$stage/release.json"
digest="$(python3 "$directory/fetch-ovmf.py" digest "$stage/release.json")"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --connect-timeout 10 --max-time 90 --max-filesize 16777216 \
  "https://github.com/Ceyeberkepp/LightNas/releases/download/$tag/$asset" -o "$stage/firmware.zip"
mkdir "$stage/firmware"
python3 "$directory/fetch-ovmf.py" extract "$stage/firmware.zip" "$stage/firmware" "$digest"
bash "$directory/install-ovmf.sh" "$stage/firmware"

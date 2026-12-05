#!/usr/bin/env bash
# Install only a reviewed, boot-tested build from this repository's workflow.
set -euo pipefail
[[ "$EUID" == 0 ]] || { echo 'Run as root.' >&2; exit 1; }
[[ "$(uname -m)" == x86_64 ]] || { echo 'This firmware is x86-64 only.' >&2; exit 1; }
src="$(realpath "${1:?Usage: install-ovmf.sh ARTIFACT_DIRECTORY}")"
dest=/usr/share/lightnas/firmware/ovmf-x64-202608
[[ "$(cat "$src/EDK2-REVISION")" == 2970e5699ba6267f3384ffab20f96647578aebc8 ]]
(cd "$src"; sha256sum --check SHA256SUMS)
[[ $(($(stat -c %s "$src/OVMF_CODE.fd")+$(stat -c %s "$src/OVMF_VARS.fd"))) == 4194304 ]]
# Never replace firmware already referenced by VMs. Firmware updates must use a new versioned directory.
if [[ -e "$dest" ]]; then
  cmp "$src/OVMF_CODE.fd" "$dest/OVMF_CODE.fd"
  cmp "$src/OVMF_VARS.fd" "$dest/OVMF_VARS.fd"
  exit 0
fi
install -d -m 0755 "$(dirname "$dest")"
stage="$(mktemp -d "$(dirname "$dest")/.pending.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
chmod 0755 "$stage"
for f in OVMF_CODE.fd OVMF_VARS.fd EDK2-LICENSE.txt EDK2-REVISION; do
  install -m 0644 "$src/$f" "$stage/$f"
done
mv -T --no-clobber "$stage" "$dest"
echo 'LightNAS UEFI branding available for new VMs; existing VMs unchanged.'

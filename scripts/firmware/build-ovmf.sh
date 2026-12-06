#!/usr/bin/env bash
# Build a separate LightNAS firmware (not a modification to host firmware).
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
out="$(realpath -m "${1:?Usage: build-ovmf.sh OUTPUT_DIRECTORY}")"
version=2970e5699ba6267f3384ffab20f96647578aebc8
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --depth 1 --branch edk2-stable202608 https://github.com/tianocore/edk2.git "$work/edk2"
cd "$work/edk2"
[[ "$(git rev-parse HEAD)" == "$version" ]]
git submodule update --init --recursive --depth 1
python3 "$repo/scripts/firmware/make-logo.py" "$repo/public/assets/lightnas-logo.png" MdeModulePkg/Logo/Logo.bmp
mkdir -p "$out"
cp MdeModulePkg/Logo/Logo.bmp "$out/Logo.bmp"
# Standard non-Secure-Boot 4 MiB profile; explicit selection only.
env -u WORKSPACE -u EDK_TOOLS_PATH bash OvmfPkg/build.sh -a X64 -b RELEASE -t GCC -n "$(nproc)" -D FD_SIZE_4MB -D SECURE_BOOT_ENABLE=FALSE
fv=Build/OvmfX64/RELEASE_GCC/FV
install -m 0644 "$fv/OVMF_CODE.fd" "$out/OVMF_CODE.fd"
install -m 0644 "$fv/OVMF_VARS.fd" "$out/OVMF_VARS.fd"
cp License.txt "$out/EDK2-LICENSE.txt"
printf '%s\n' "$version" > "$out/EDK2-REVISION"
(cd "$out"; sha256sum OVMF_CODE.fd OVMF_VARS.fd Logo.bmp EDK2-LICENSE.txt EDK2-REVISION > SHA256SUMS)

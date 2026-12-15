#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
destination="${2:-/usr/local/bin/lds-mount}"
case "${1:-}" in
  amd64) ;;
  *) echo '      LDS: Native mount client currently packaged for amd64 only.'; exit 0 ;;
esac

# Built by scripts/package-lds-mount-client.sh. Pin the immutable archive,
# extracted client and locked source inputs. Refuse stale source/client pairs.
archive_url='https://raw.githubusercontent.com/Ceyeberkepp/LightNas/772f80bfec5466656f3a10f9c46fbe81e24a10a7/test-artifacts/lightnas-lds-mount-append-amd64.tar.gz'
archive_sha='dac1496930e01c5fc90937a62df05f5a6c46db9e05b747ce776295a9994310f2'
client_sha='6e5d7cbf4fddc0246f3bb8b63b71a559b12c6bbc8c93531248586ee4e10a86d0'
if ! (cd "$root" && sha256sum --check --status <<'SOURCE'
f7b89462dfcab0419045521eb03784dd4449144975acb1d9d3fa9effde1c7064  native/lds-mount/src/main.rs
ffa15f9e00d3db6209c7334add8e0755c9b9653d01c3fcb7264cde23169a4d0f  native/lds-mount/Cargo.toml
fce6195f735c64ac4b45a60af80e5691055817a77b353cb7484a3866f9f3885e  native/lds-mount/Cargo.lock
SOURCE
); then
  echo 'LDS: mounted client source changed; refresh the pinned native package before installing.' >&2
  exit 1
fi

if [[ -f "$destination" && ! -L "$destination" && -x "$destination" ]] &&
   printf '%s  %s\n' "$client_sha" "$destination" | sha256sum --check --status; then
  exit 0
fi

work="$(mktemp -d)"
stage=''
cleanup() { rm -rf -- "$work"; if [[ -n "$stage" ]]; then rm -f -- "$stage"; fi; }
trap cleanup EXIT
# The standard Git checkout already contains the pinned package. Prefer it
# so a redundant download is not needed for clean installs or upgrades.
bundled="$root/test-artifacts/${archive_url##*/}"
if [[ -e "$bundled" || -L "$bundled" ]]; then
  if [[ ! -f "$bundled" || -L "$bundled" ]]; then
    echo 'LDS: Bundled native mount archive is not a regular file.' >&2
    exit 1
  fi
  cp --no-dereference -- "$bundled" "$work/client.tar.gz"
else
  curl --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 10 --max-time 60 \
    --max-filesize 2097152 -fsSL "$archive_url" -o "$work/client.tar.gz"
fi
if [[ ! -f "$work/client.tar.gz" || -L "$work/client.tar.gz" ]] ||
   ! printf '%s  %s\n' "$archive_sha" "$work/client.tar.gz" | sha256sum --check --status; then
  echo 'LDS: Native mount archive failed verification. Existing client was not changed.' >&2
  exit 1
fi
# Extract only the verified binary bytes, never any archive paths or scripts.
tar -xzOf "$work/client.tar.gz" lightnas-lds-mount-kit/lds-mount > "$work/lds-mount"
printf '%s  %s\n' "$client_sha" "$work/lds-mount" | sha256sum --check --status

dir="$(dirname -- "$destination")"
install -d -m 0755 -- "$dir"
stage="$(mktemp -- "$dir/.lds-mount.XXXXXX")"
install -m 0755 -- "$work/lds-mount" "$stage"
mv -fT -- "$stage" "$destination"
stage=''
echo '      LDS: Verified native mount client installed.'

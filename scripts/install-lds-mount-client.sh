#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
destination="${2:-/usr/local/bin/lds-mount}"
case "${1:-}" in
  amd64) ;;
  *) echo '      LDS: Native mount client currently packaged for amd64 only.'; exit 0 ;;
esac

# This is the static amd64 client smoke-tested on Proxmox LXC. Pin both its
# immutable repository commit and digests. Refuse stale source/client pairs.
archive_url='https://raw.githubusercontent.com/Ceyeberkepp/LightNas/86142fb6dc266792e1c53a15955c13705b391f7f/test-artifacts/lightnas-lds-mount-test-amd64.tar.gz'
archive_sha='40130841bd16c30a8fda20b83fa8a12e8541abf38d2152bd35c4472001b55e2f'
client_sha='7886dce7e8ee7c46fbf501521f0ce6f28f4217698d7b98fa5fbd2aae9ac6d469'
if ! (cd "$root" && sha256sum --check --status <<'SOURCE'
12d8da600c71b29de677f30a391dca0bf9921baa7b7e1de967f541cc005a00fd  native/lds-mount/src/main.rs
ffa15f9e00d3db6209c7334add8e0755c9b9653d01c3fcb7264cde23169a4d0f  native/lds-mount/Cargo.toml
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
curl --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 10 --max-time 60 \
  --max-filesize 2097152 -fsSL "$archive_url" -o "$work/client.tar.gz"
printf '%s  %s\n' "$archive_sha" "$work/client.tar.gz" | sha256sum --check --status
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

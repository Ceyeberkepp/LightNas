#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
state="${LIGHTNAS_LDS_STATE_DIR:-}"
binding="${LIGHTNAS_LDS_EXPECTED_BINDING:-}"
runtime=/run/lightnas-lds-live
target=/mnt/lightnas-lds-live/mount

client=/usr/local/bin/lds-mount
bridge_pid=''
mount_pid=''
mounted() { findmnt --mountpoint "$target" --noheadings --output SOURCE 2>/dev/null | grep -Fxq lds-live; }
cleanup() {
  if mounted; then /usr/bin/fusermount3 -u "$target" || true; fi
  if [[ -n "$mount_pid" ]]; then kill -TERM "$mount_pid" 2>/dev/null || true; fi
  if [[ -n "$bridge_pid" ]]; then kill -TERM "$bridge_pid" 2>/dev/null || true; fi
  wait || true
  if [[ -n "${work:-}" ]]; then rm -f -- "$socket"; rmdir -- "$work" || true; fi
}
[[ "$EUID" -ne 0 && "$state" = /* && -d "$runtime" && -O "$runtime" && ! -L "$runtime" ]] || exit 1
[[ "$binding" =~ ^[0-9a-f]{64}$ && -c /dev/fuse && -x "$client" ]] || exit 1
# Do not take over an existing mount (including a stale or non-LDS mount).
if findmnt --mountpoint "$target" --noheadings >/dev/null 2>&1; then exit 1; fi
[[ -d "$target" && ! -L "$target" && -O "$target" && "$(realpath -- "$target")" == "$target" &&
   "$(stat -c '%a' -- "$target")" == 700 && -z "$(find "$target" -mindepth 1 -maxdepth 1 -print -quit)" ]] || exit 1
work="$(mktemp -d "$runtime/session.XXXXXX")"
socket="$work/bridge.sock"
trap cleanup EXIT
trap 'exit 0' TERM INT
/bin/bash "$(dirname -- "${BASH_SOURCE[0]}")/lds-cluster.sh" "$state" live-serve "$socket" "$binding" &
bridge_pid=$!
# The mount client validates the private bridge mode and pins inode identity.
for ((i=0; i<100; i++)); do
  kill -0 "$bridge_pid" 2>/dev/null || exit 1
  [[ ! -L "$socket" && -S "$socket" ]] && break
  sleep 0.1
done
[[ -S "$socket" && ! -L "$socket" ]] || exit 1
"$client" --experimental-write "$socket" "$target" &
mount_pid=$!
wait -n "$bridge_pid" "$mount_pid"

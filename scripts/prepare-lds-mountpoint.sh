#!/usr/bin/env bash
set -Eeuo pipefail

root=/mnt
parent="$root/lightnas-lds-live"
target="$parent/mount"
uid="$(id -u lightnas)"
gid="$(id -g lightnas)"

# Ubuntu's stock fusermount3 confinement permits /mnt, not arbitrary /run
# paths. Keep /run for the private socket and leave all host policies intact.
check_directory() {
  local path="$1" owner group mode
  read -r owner group mode < <(stat -c '%u %g %a' -- "$path")
  [[ -d "$path" && ! -L "$path" && "$owner" == "$2" &&
    ( "$3" == '*' || "$group" == "$3" ) && ( "$4" == '*' || "$mode" == "$4" ) &&
    $((8#$mode & 0022)) -eq 0 ]]
}
[[ "$EUID" == 0 ]] || exit 1
if ! check_directory "$root" 0 '*' '*'; then
  echo 'LDS: /mnt must be an existing, root-owned non-writable directory for other accounts.' >&2
  exit 1
fi
if [[ ! -e "$parent" && ! -L "$parent" ]]; then
  mkdir -m 0711 -- "$parent"
fi
if ! check_directory "$parent" 0 0 711; then
  echo 'LDS: Existing /mnt/lightnas-lds-live was not changed; the mount parent is not the expected private directory.' >&2
  exit 1
fi
if findmnt --mountpoint "$target" --noheadings >/dev/null 2>&1; then
  # Do not chown, inspect, or replace any live filesystem.
  echo 'LDS: Existing mount left unchanged.'
  exit 0
fi
if [[ ! -e "$target" && ! -L "$target" ]]; then
  install -d -m 0700 -o "$uid" -g "$gid" -- "$target"
fi
if ! check_directory "$target" "$uid" "$gid" 700; then
  echo 'LDS: Existing mount directory was not changed; check its ownership and permissions.' >&2
  exit 1
fi

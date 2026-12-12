#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
service=lightnas-lds-live.service
unit="/etc/systemd/system/$service"
target=/mnt/lightnas-lds-live/mount
die() { printf 'LDS: %s\n' "$*" >&2; exit 1; }

render_unit() {
  # This path is inserted into systemd syntax, not shell syntax.
  [[ "$root" =~ ^/[a-zA-Z0-9._/-]+$ ]] || die 'Checkout path contains unsupported characters.'
  cat <<EOF
[Unit]
Description=LightNAS experimental writable LDS mount
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=lightnas
Group=lightnas
EnvironmentFile=-/etc/lightnas/runtime.env
EnvironmentFile=/run/lightnas-lds-live-request.env
RuntimeDirectory=lightnas-lds-live
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
UMask=0077
ExecStart=/bin/bash ${root}/scripts/lds-live-mount.sh
KillMode=mixed
TimeoutStopSec=25
EOF
}

case "${1:-}" in
  --render-unit) [[ "$#" == 1 ]] || die 'Unexpected arguments.'; render_unit; exit ;;
  --install-unit|--reconcile) [[ "$#" == 1 ]] || die 'Unexpected arguments.' ;;
  *) die 'Use --reconcile on an existing appliance or --render-unit to inspect the unit.' ;;
esac

[[ "$EUID" == 0 ]] || die 'Run this command as root.'
render_unit >/dev/null
[[ -f "$root/scripts/lds-live-mount.sh" ]] || die 'Managed mount script not found.'
state="$(systemctl show "$service" -p ActiveState --value)"
if [[ "$state" != inactive && "$state" != failed ]]; then
  die 'The mount unit is active or transitioning. Leave it alone until safely unmounted.'
fi
if findmnt --mountpoint "$target" --noheadings >/dev/null 2>&1; then
  die 'The LDS target is already mounted; it was left untouched.'
fi
fragment="$(systemctl show "$service" -p FragmentPath --value)"
[[ -z "$fragment" || "$fragment" == "$unit" ]] || die 'A differently located unit is already configured.'
if [[ -e "$unit" || -L "$unit" ]]; then
  [[ -f "$unit" && ! -L "$unit" ]] && cmp -s "$unit" <(render_unit) ||
    die 'Existing custom or masked LDS unit left unchanged.'
fi

if [[ "$1" == --reconcile ]]; then
  [[ "$(dpkg --print-architecture)" == amd64 ]] || die 'The native client is currently packaged only for amd64.'
  [[ -x /usr/bin/fusermount3 && -c /dev/fuse ]] ||
    die 'FUSE 3 and /dev/fuse are required. For containers, check host device access.'
  [[ "$(systemctl show lightnas.service -p WorkingDirectory --value)" == "$root" ]] ||
    die 'The running LightNAS installation does not match this checkout.'
  systemctl is-active --quiet lightnas-host-agent.service || die 'The LightNAS host agent must already be running.'
  bash "$root/scripts/install-lds-mount-client.sh" amd64
  bash "$root/scripts/prepare-lds-mountpoint.sh"
fi

if [[ ! -e "$unit" ]]; then
  staged="$(mktemp -- /etc/systemd/system/.lightnas-lds-live.XXXXXX)"
  trap 'rm -f -- "$staged"' EXIT
  render_unit >"$staged"
  chmod 0644 "$staged"
  # No replace: an administrator may have created a unit after preflight.
  ln -T -- "$staged" "$unit" || die 'A unit appeared during setup; it was not overwritten.'
fi

if [[ "$1" == --reconcile ]]; then
  systemctl daemon-reload
  systemctl restart lightnas-host-agent.service
  systemctl is-active --quiet lightnas-host-agent.service
  echo 'LDS: Managed mount components are installed. No namespace was configured, initialized or mounted.'
fi

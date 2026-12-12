#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 3 || ! -d "$1" || "$1" != /* ]]; then
  echo "usage: lds-snapshot-service.sh STATE_DIR SNAPSHOT PRIVATE_SOCKET" >&2
  exit 2
fi
# Lock the existing state directory, not a newly created file or a raw disk.
# All other namespace owners must use the same lock before opening this state.
exec flock -n --no-fork "$1" node "$(dirname "$(realpath "$0")")/lds-snapshot-service.mjs" "$@"

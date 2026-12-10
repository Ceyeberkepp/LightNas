#!/usr/bin/env bash
set -euo pipefail
if [[ $# -lt 2 || ! -d "$1" || "$1" != /* ]]; then
  echo "usage: lds-cluster.sh PRIVATE_STATE_DIR COMMAND [ARGUMENTS]" >&2
  exit 2
fi
exec flock -n --no-fork "$1" node "$(dirname "$(realpath "$0")")/lds-cluster.mjs" "$@"

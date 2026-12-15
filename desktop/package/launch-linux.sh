#!/usr/bin/env sh
set -eu
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
case "$#:${1:-}" in
  0:) exec "$base/runtime/electron" "$base/app/desktop/window/main.mjs" ;;
  1:--smoke-test) exec "$base/runtime/electron" --ozone-platform=headless --disable-gpu "$base/app/desktop/window/smoke.mjs" ;;
  *) printf 'Usage: %s [--smoke-test]\n' "$0" >&2; exit 2 ;;
esac

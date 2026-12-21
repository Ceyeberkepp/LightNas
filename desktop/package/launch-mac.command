#!/bin/sh
set -eu
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec "$base/runtime/Electron.app/Contents/MacOS/Electron" "$base/app/desktop/window/main.mjs"

#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
target=x86_64-unknown-linux-musl
manifest="$root/native/lds-mount/Cargo.toml"
destination="$root/dist/lds-native"

if (( EUID == 0 )); then
  echo 'Build the LDS client as an unprivileged build user, not root.' >&2
  exit 1
fi
if [[ "$(uname -s):$(uname -m)" != Linux:x86_64 ]]; then
  echo 'The amd64 ISO build requires an x86_64 Linux build host.' >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export CARGO_TARGET_DIR="$work/target"
cargo test --locked --manifest-path "$manifest" --target "$target"
cargo build --release --locked --manifest-path "$manifest" --target "$target"
binary="$CARGO_TARGET_DIR/$target/release/lds-mount"
# Reject a client that would fail in the offline guest due to a dynamic loader.
readelf -h "$binary" | grep -Fq 'Advanced Micro Devices X86-64'
if readelf -l "$binary" | grep -q 'INTERP'; then
  echo 'Expected a static amd64 client for the ISO.' >&2
  exit 1
fi
"$binary" --version | grep -Fx "lds-mount $(sed -n 's/^version = "\(.*\)"$/\1/p' "$manifest")"
install -d -m 0755 "$destination"
install -m 0755 "$binary" "$destination/lds-mount"

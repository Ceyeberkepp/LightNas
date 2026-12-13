#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
output="$(realpath -m -- "${1:?Usage: package-lds-mount-client.sh OUTPUT.tar.gz}")"
target=x86_64-unknown-linux-musl
toolchain=1.96.0
# Requires Rust toolchain and musl std for the target; no runtime dependencies
# should be needed on the appliance beyond the normal FUSE prerequisites.
export CARGO_TARGET_DIR="$(realpath -m -- "${CARGO_TARGET_DIR:-$root/native/lds-mount/target}")"
export CARGO_PROFILE_RELEASE_STRIP=symbols
cargo "+$toolchain" build --release --locked --target "$target" \
  --manifest-path "$root/native/lds-mount/Cargo.toml"
binary="$CARGO_TARGET_DIR/$target/release/lds-mount"
program_headers="$(readelf -l "$binary")"
dynamic_entries="$(readelf -d "$binary")"
if grep -q INTERP <<< "$program_headers" || grep -q NEEDED <<< "$dynamic_entries"; then
  echo "LDS: mount package must not depend on the appliance's dynamic linker or libraries." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
install -D -m 0755 -- "$binary" "$work/lightnas-lds-mount-kit/lds-mount"
(
  cd "$work"
  tar --format=ustar --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - lightnas-lds-mount-kit/lds-mount |
    gzip -n > "$work/client.tar.gz"
)
if (( $(stat -c %s -- "$work/client.tar.gz") > 2097152 )); then
  echo 'LDS: archive exceeds the one-click installer limit.' >&2
  exit 1
fi
install -m 0644 -- "$work/client.tar.gz" "$output"
sha256sum -- "$output" "$binary"
(cd "$root" && sha256sum -- native/lds-mount/src/main.rs native/lds-mount/Cargo.toml native/lds-mount/Cargo.lock)

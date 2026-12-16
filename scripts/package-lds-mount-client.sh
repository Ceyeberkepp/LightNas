#!/usr/bin/env bash
set -Eeuo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if (( $# < 1 || $# > 2 )); then
  echo 'Usage: package-lds-mount-client.sh OUTPUT.tar.gz [amd64|arm64|armhf|i386|riscv64]' >&2
  exit 2
fi
output="$(realpath -m -- "$1")"
arch="${2-amd64}"
case "$arch" in
  amd64)   target=x86_64-unknown-linux-musl;      elf=ELF64; machine='Advanced Micro Devices X86-64' ;;
  arm64)   target=aarch64-unknown-linux-musl;     elf=ELF64; machine='AArch64' ;;
  armhf)   target=armv7-unknown-linux-musleabihf; elf=ELF32; machine='ARM' ;;
  i386)    target=i686-unknown-linux-musl;       elf=ELF32; machine='Intel 80386' ;;
  riscv64) target=riscv64gc-unknown-linux-musl;  elf=ELF64; machine='RISC-V' ;;
  *) echo "LDS: unsupported package architecture: $arch" >&2; exit 2 ;;
esac
toolchain=1.96.0
# Requires Rust toolchain and musl std for the target; no runtime dependencies
# should be needed on the appliance beyond the normal FUSE prerequisites.
export CARGO_TARGET_DIR="$(realpath -m -- "${CARGO_TARGET_DIR:-$root/native/lds-mount/target}")"
export CARGO_PROFILE_RELEASE_STRIP=symbols
if [[ "$arch" != amd64 ]]; then
  # Use Rust's own linker and bundled musl sysroot for cross-built candidates.
  sysroot="$(rustc "+$toolchain" --print sysroot)"
  host="$(rustc "+$toolchain" -vV | sed -n 's/^host: //p')"
  linker="$sysroot/lib/rustlib/$host/bin/rust-lld"
  [[ -x "$linker" ]] || { echo 'LDS: rust-lld is required for alternate targets.' >&2; exit 1; }
  # Cargo's encoded flags take precedence over user and target-specific flags.
  export CARGO_ENCODED_RUSTFLAGS="-C"$'\x1f'"linker=$linker"$'\x1f'"-C"$'\x1f'"link-self-contained=yes"$'\x1f'"-C"$'\x1f'"target-feature=+crt-static"
fi
cargo "+$toolchain" build --release --locked --target "$target" \
  --manifest-path "$root/native/lds-mount/Cargo.toml"
binary="$CARGO_TARGET_DIR/$target/release/lds-mount"
elf_header="$(LC_ALL=C readelf -h "$binary")"
if [[ "$(awk -F ': *' '/Class:/ {print $2}' <<< "$elf_header")" != "$elf" ||
      "$(awk -F ': *' '/Machine:/ {print $2}' <<< "$elf_header")" != "$machine" ]]; then
  echo "LDS: generated binary does not match $arch." >&2
  exit 1
fi
program_headers="$(LC_ALL=C readelf -l "$binary")"
dynamic_entries="$(LC_ALL=C readelf -d "$binary")"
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

# External backup intake: verification foundation

A trusted operator configures a Linux intake root and a single producer ID.
Existing authenticated tools can eventually place flat, finished archives
in `ROOT/SOURCE_ID/BUNDLE_UUID/`. This module does not create shares,
start listeners, unpack archives, overwrite files, or restore data.

Each bundle needs `manifest.json` with `version: 1`, `sourceId`, `bundleId`,
and an `artifacts` array of `{ name, size, sha256 }`. Publish a completed
bundle only after its producer has closed the files. Provide the exact
manifest byte digest from a separately protected source, not a checksum
file adjacent to the backups. A checksum match does not authenticate a
sender, prove application consistency, or prove a restore works.

Verification accepts up to 64 regular artifact files, 256 MiB per file and
1 GiB total. It refuses unexpected entries, symlinks, hard links, traversal,
other-device mounts, partial uploads and changed or corrupt contents. The
operator must control the root and its mount layout; same-device bind mounts
are not detected. The result reflects the bytes observed during verification
only, not a guarantee against a later change.

The verifier is not wired to the appliance UI or a public endpoint. Next:
bind inspection to an authenticated producer and publish an independent
receipt for a sealed bundle, then test a verified recovery.

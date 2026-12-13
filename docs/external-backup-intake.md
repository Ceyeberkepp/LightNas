# External backup intake: verification foundation

A trusted operator configures a Linux intake root a single producer ID, and that producer’s Ed25519 public key (SPKI PEM).
Existing authenticated tools can eventually place flat, finished archives
in `ROOT/SOURCE_ID/BUNDLE_UUID/`. This module does not create shares,
start listeners, unpack archives, overwrite files, or restore data.

Each bundle needs `manifest.json` with `version: 1`, `sourceId`, `bundleId`,
and an `artifacts` array of `{ name, size, sha256 }`. Publish a completed
bundle only after its producer has closed the files. The producer signs the
following exact UTF-8 bytes (one LF after every line, including the last):

```text
LightNAS external backup intake v1
SOURCE_ID
BUNDLE_UUID
MANIFEST_SHA256
```

Send the proof as `{ version: 1, sourceId, bundleId, manifestSha256, signature }`,
using the lowercase SHA-256 of the exact manifest bytes and unpadded base64url
for the 64-byte signature. A key supplied in a bundle or proof is not trusted.
A successful check identifies the configured signer and verifies bytes; it
does not prove application consistency or a successful restore.

Verification accepts up to 64 regular artifact files, 256 MiB per file and
1 GiB total. It refuses unexpected entries, symlinks, hard links, traversal,
other-device mounts, partial uploads and changed or corrupt contents. The
operator must control the root and its mount layout; same-device bind mounts
are not detected. The result reflects the bytes observed during verification
only, not a guarantee against a later change.

The verifier is not wired to the appliance UI or a public endpoint. Next:
stage a sealed copy and publish an independent receipt, then test recovery.
This check is read-only and does not enforce one-time intake of a bundle.

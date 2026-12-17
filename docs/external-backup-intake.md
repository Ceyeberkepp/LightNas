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

## Sealing a verified copy

Create a separate private store (mode 0700, owned by the service user).
Do not place it inside a share, expose it to producers, or mount it back
under the intake root. The trusted administrator controls both roots,
their ancestors, and all mount aliases. Use a local filesystem supporting
durable directory sync and atomic hard links.

The sealer copies bounded files into private staging, rechecks the copy
against the original proof, and syncs the files and directories. It then
publishes a receipt at `STORE/SOURCE_ID.BUNDLE_UUID.json` using a no-replace
link. Only receipt-indexed backups are committed. A retry or concurrent
submission of the same ID cannot replace an existing receipt or committed
copy. The receipt includes the proof and the private object directory
name. Do not use that name as an untrusted download or restore path.
Interrupted processes can leave unindexed objects; automatic cleanup is
not implemented. A published receipt whose final sync failed is reported
as unconfirmed, and the sealer retains the data.

## Rechecking recovery bytes

The read-only recovery check needs only the private store, a source and
its pinned producer public key, and a bundle ID. It requires the published
receipt and its matching stored copy. It recomputes the manifest and
artifact digests and verifies the producer signature again. The original
incoming share can be offline. Missing data, corrupt data, or mismatched
receipt metadata all fail closed. Keep the trusted public key used for the
backup available after any key rotation.

These functions are not wired to the appliance UI or a public
endpoint. A sealed copy is protected from this intake operation overwriting
it, not immutable against administrators. A byte check is not an application restore.

## Disposable recovery rehearsal

Configure a separate service-owned 0700 scratch root that is not a backup
store, incoming share, live restore path, or alias of any of them. The
rehearsal checks the indexed receipt, streams a fresh copy of the raw
artifacts, and verifies that copy against the original signed manifest.
It removes only the scratch directory it created. It does not publish or
extract the copied archives, mount volumes, or restore an application.
`artifactCopyTested: true` records that the artifacts were copied and verified;
`restoreTested: false` means application recovery still needs a separate test.

## Local operator command

Keep the version-1 JSON configuration in a regular, private 0600 file
owned by the account running the command, with administrator-controlled
parent directories. The exact fields are `version`, `root`, `storeRoot`,
`rehearsalRoot`, `sourceId`, and `producerPublicKey` (the literal PEM
public key, not a path). Use absolute, canonical, disjoint directories.
Do not reuse a live mount or bind-mount alias as rehearsal space. The
producer's private key does not belong on the appliance.

```sh
node scripts/external-backup.mjs /absolute/operator.json verify < proof.json
node scripts/external-backup.mjs /absolute/operator.json seal < proof.json
node scripts/external-backup.mjs /absolute/operator.json check BUNDLE_UUID
node scripts/external-backup.mjs /absolute/operator.json rehearse BUNDLE_UUID
```

These commands are local only and not installed as a service. The proof
arrives on standard input; it cannot select a path or key. Commands print
one JSON summary on success and exit nonzero on failure.

## Preparing a backup on the sending Linux machine

Put only finished export files in a dedicated flat artifact directory.
Use a separate private output directory (0700) and an Ed25519 private
key file (0600) owned by the command's user and outside both directories.
Protect the parent paths and do not reuse bind-mounted aliases.

```sh
node scripts/prepare-external-backup.mjs SOURCE_ID /absolute/finished /absolute/private-output /absolute/private/producer.pem
```

The producer command creates a new bundle and prints one JSON object
with `bundleDirectory` and `proof`. It does not contact the NAS. Transfer
only the completed bundle contents to `ROOT/SOURCE_ID/BUNDLE_UUID/` by an
approved method, and pass the `proof` object separately to the NAS operator
command. Register the matching public key with the NAS in advance. Do not
copy the private key or include any secrets in the artifact folder.

## Export a verified recovery copy

A version-1 operator config may also include `exportRoot`, a canonical,
private directory owned by the operator that is separate from the incoming,
sealed-store and rehearsal roots. The source machine can be offline.

```sh
node scripts/external-backup.mjs /absolute/operator.json export BUNDLE_UUID
```

This re-verifies the sealed bundle and writes a new recoverable copy, without
unpacking the original archives or overwriting an older export. Use a
directory only if it has its final `export.json`. It records the verified
artifact subdirectory and the producer's proof for separate verification.
An interrupted, unindexed directory is not a completed export. The application
restore remains a distinct operation and is not run by this command.

## Verify a sealed backup in Backups

On a Linux NAS, give the LightNAS service its own approved private operator
configuration via `LIGHTNAS_EXTERNAL_BACKUP_RECOVERY_CONFIG`. Only a signed-in
appliance administrator can use **Backups → External backups → Verify external
backup**. Enter the sealed bundle ID. LightNAS returns status and verified
byte/file counts, not raw stored paths, credentials, file contents or a restore.
The host setting is off by default and does not enable uploads or exports in the UI.

## Verify a portable export on another Linux machine

Move the complete `recovery-*` directory, including `export.json` and its
artifact subdirectory. Keep the operator's trust record separately: a JSON
object with `sourceId`, the **expected** `bundleId` from your backup records,
and `producerPublicKey` (the original registered Ed25519 public PEM). Do not
copy these values from an unverified export. No intake, sealed store, or
original appliance is needed on the verification machine.

```sh
node scripts/check-external-backup-export.mjs /absolute/recovery-copy < trusted-backup.json
```

The check reads the signed manifest and every bounded artifact without
writing, unpacking or restoring anything. A successful result reports
`export-bytes-reverified` and `restoreTested: false`. It does not prove that an
application can start from the backup.

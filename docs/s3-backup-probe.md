# Native S3 backup: read-only destination probe

This server-side module uses S3 directly, without rclone or an AWS account
for self-hosted S3-compatible storage. The probe accepts a path-style HTTPS
origin from trusted host configuration, not from a user request, and never
follows redirects. The endpoint must have a certificate trusted by the host.
AWS remains optional and uses regional endpoints and a required expected
bucket owner. The probe supports temporary credentials and never returns
credentials. Existing rclone destinations are unchanged.

[HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html)
checks bucket access, not object read/write permissions under the reserved
prefix. The AWS path also checks the expected owner; compatible services do
not make that AWS ownership claim. The probe does not guess whether generic
denial statuses mean an inaccessible or missing bucket.

In the existing **Backups** window, an administrator can select **Check native
S3**. It sends an empty authenticated request; browser-provided endpoints,
bucket names, prefixes and credentials are rejected. Configure one destination
from the host (not from a shell command line, web form, or repository). Set the
following variables in a root-controlled, non-world-readable environment file
for the LightNAS service, then load it through the normal service configuration:

| Variable | Use |
| --- | --- |
| `LIGHTNAS_S3_BACKUP_ENDPOINT` | HTTPS origin for a compatible server; omit for AWS |
| `LIGHTNAS_S3_BACKUP_REGION` | Signing region |
| `LIGHTNAS_S3_BACKUP_BUCKET` | Existing bucket |
| `LIGHTNAS_S3_BACKUP_PREFIX` | Reserved, non-empty backup prefix |
| `LIGHTNAS_S3_BACKUP_OWNER` | Required 12-digit AWS bucket owner; omit for compatible storage |
| `LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID` | Scoped service access key |
| `LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY` | Corresponding service secret |
| `LIGHTNAS_S3_BACKUP_SESSION_TOKEN` | Optional temporary session token |

Use credentials dedicated to the configured destination. This button neither
writes nor schedules backups.

## Object transfer foundation

The server-side library also supports a bounded single-object transfer (up to
8 MiB), used by the opt-in file job. It addresses objects by SHA-256
under the configured prefix, signs the checksum and conditional PUT, and
requires an independently retained digest-and-length receipt to return any
restored bytes. A pre-existing object is not considered verified until that
read succeeds. The test uses a disposable loopback HTTP fixture, not a live
S3 account. S3-compatible providers still need independent qualification for
conditional writes and checksum headers.

## Versioned file manifest

A canonical version 1 manifest lists relative file paths, byte counts, whole
file SHA-256 digests, and ordered object receipts. A trusted catalog must
retain the manifest receipt separately so the target cannot substitute
another recovery point. The reader validates the manifest, verifies each
object, and returns only a complete file that matches its saved digest.
The buffered reader never writes to the filesystem and is bounded to 32 MiB.
Larger files require the staged path below. There is no scheduled S3 job.

## Local recovery-point catalog

The catalog stores only recovery-point IDs, timestamps, a destination binding
identifier, and manifest digests and lengths. It separates this trusted record
from the object store. It publishes a complete record atomically without
replacing an existing one and verifies stored records when reopening them.
Select a private local directory owned by the LightNAS service. The catalog backs the opt-in file job. For offsite disaster
recovery, make a separate protected copy of the catalog; the remote objects
alone are not a trusted recovery-point index.

## Verified single-file job

The internal file job accepts up to 32 MiB of already-selected source bytes,
splits them into chunks, and reads each chunk and the manifest back from S3
before publishing a recovery point. A restore reloads that point from the
local catalog, checks that it matches the configured destination, and returns
only verified bytes. No live job, filesystem source picker, restore download,
or scheduler calls this library yet. Failed jobs do not publish a recovery
point; some unreferenced remote objects can remain, and the job never deletes
objects that another recovery point might use.

The file job can also place verified bytes under a new filename in an
operator-configured private staging directory. The name cannot contain
directories, and an existing file or symlink is never replaced. The completed
file is published atomically; failed integrity checks leave no staging file.
This remains an internal operation, not a live restore-in-place control.

An internal source reader can preview a single file under an
operator-approved local source directory, then hand the reviewed bytes to
the verified backup job. It uses relative paths and descriptor-bound reads,
rejects symlinks, hard links, and other-device mounts, and refuses a file
that changed or was replaced after the preview. Choose and protect the
source mount layout on the host; same-device bind mounts are not detected
by this check. A source revision is not an authorization token; the admin API requires a separate confirmation.

## Opt-in single-file preview and approval API

The file job API is disabled unless the host sets
`LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS=1` together with the S3 destination and
credentials above, an approved `LIGHTNAS_S3_BACKUP_SOURCE_ROOT`, and a separate
private `LIGHTNAS_S3_BACKUP_CATALOG_ROOT`. Both directories must already exist at their canonical paths, and cannot overlap.
Use a service-owned private catalog directory, separate from source data. If a
configured directory is replaced while LightNAS is running, new writes stop
until the configuration is reviewed and the service restarted. The host
operator remains responsible for keeping bind mounts separated.
The admin-only preview accepts a relative logical file path and shows the exact
destination. Execution requires affirmative, single-use confirmation in the
same authenticated browser session, within two minutes. If the source changes
after preview, the job fails without sending file data. The API is tested
locally with a simulated S3 endpoint. When enabled on the host, the Backups tab adds **Back up file to S3** for
administrators. It prompts for the relative source, shows its size and exact
destination, and requires a separate **Run this backup** confirmation. A
successful job returns a recovery-point ID. Cancel does not run a backup.
There is no scheduled job or restore-in-place UI.

## Browse and download a verified recovery point

An administrator can open **S3 recovery points** in Backups on a host
with native file jobs enabled. A recovery-only appliance may instead set
`LIGHTNAS_S3_BACKUP_ENABLE_RECOVERY=1` without enabling file jobs or
configuring a source directory. Point it to the existing private catalog and
configured S3 destination, with credentials restricted to read access.
The backup preview and run routes remain unavailable in recovery-only mode. The list is filtered to the current destination
and exposes only the recovery-point ID and creation time. Selecting a point
loads its verified manifest. **Download verified file** streams no partial
data: the server first validates the manifest, every chunk, and the complete
file, then responds with a no-cache binary attachment. A download does not
write to existing appliance paths. This remains a small-file preview, not a
scheduled backup, restore-in-place, or full system recovery workflow.

## HTTPS qualification

The integration test uses an ephemeral loopback HTTPS endpoint and test-only
keys. It verifies that the client rejects the untrusted certificate, then
accepts the same server with explicit CA trust. The fixture checks SigV4 on
the actual HEAD, conditional PUT, and GET requests, including duplicate
objects, and the test verifies the recovered bytes. The test requires the
OpenSSL command-line tool; it does not establish compatibility with any
production S3 provider.

**Verify only** is an alternative to downloading in the recovery point
file picker. LightNAS reads and checks the manifest and each object, then
checks the assembled file digest incrementally. Only the verification
result reaches the browser. This is a point-in-time integrity check, not
a local restore or a guarantee of future availability.

## Keeping a separate copy of the recovery index

Run the offline export as the account that owns the catalog. Both
directories must be private and separate; use a new filename. The tool
never contacts the object store, refuses corrupt records, and exports
every record within the bounded catalog, not just the latest browser
page.

```sh
node scripts/export-s3-recovery-index.mjs /absolute/private-catalog /absolute/private-export recovery-index.json
```

Keep the exported file and the printed SHA-256 digest in independently
protected storage. The index contains recovery IDs and manifest receipts,
not object contents, bucket credentials or source paths. Export is not
import or restore; this preview does not install an index into another
appliance.

Verify a saved copy offline before using it for disaster recovery:

```sh
node scripts/check-s3-recovery-index.mjs /absolute/private-export recovery-index.json TRUSTED_SHA256
```

Use the digest kept separately at export time. A verified export can
serve as a read-only catalog for the recovery library even if the primary
index is lost. Recovery still needs the correct configured S3 destination,
credentials, and intact objects. The check neither installs an index nor
restores files.

## Staging one recovered file without the original catalog

On a recovery host, set the same trusted S3 destination configuration
and use credentials restricted to reading the expected backup objects.
Choose a private staging directory separate from the index, live data,
and the S3 catalog.

```sh
node scripts/stage-s3-recovery-file.mjs /absolute/private-export recovery-index.json TRUSTED_SHA256 /absolute/private-stage RECOVERY_UUID 'share/file.txt' new-file.txt
```

This is an explicit, local operator action. It verifies every object and
the final file before publishing a new private file in staging. It does
not replace files, write to S3, or restore in place.

Use the exported index to find an ID, then inspect its verified manifest
to get the exact logical filename before staging:

```sh
node scripts/browse-s3-recovery-index.mjs /absolute/private-export recovery-index.json TRUSTED_SHA256 list
node scripts/browse-s3-recovery-index.mjs /absolute/private-export recovery-index.json TRUSTED_SHA256 files RECOVERY_UUID
```

Listing IDs is offline and includes every record in the export. Listing
files reads only the manifest from the configured destination. It does
not download file contents or prove that their data objects are intact.

Staged recovery verifies and writes one S3 object at a time to a private
temporary file. The final name becomes visible only after the complete
file digest matches. An error deletes the temporary copy without affecting
existing files. Browser download remains bounded to 32 MiB.

Approved native file jobs first copy the selected bytes into a private,
unlinked temporary file on the catalog filesystem. They recheck that the
source still matches the approval before any upload, then read the checked
copy in bounded chunks. The catalog filesystem needs temporary free space
for the selected file. A failed upload publishes no recovery point; verified
deduplicated objects can remain.

## Larger staged files (opt-in)

The default remains 32 MiB. Administrators may set
`LIGHTNAS_S3_BACKUP_LARGE_FILES=1` on the host, with the native file jobs
and private catalog already configured, to accept reviewed files up to
128 MiB via the private spool. Budget free space for a complete temporary
copy. Each S3 object remains at most 8 MiB. **Verify only** and the
operator's private staging command work on larger files; the buffered
browser download still rejects files over 32 MiB. This is not an image
backup or a whole-system restore feature.

Before copying the approved source, the native file job checks that the
private catalog filesystem reports enough space for the entire temporary
copy plus 8 MiB of headroom. If capacity is insufficient or cannot be
checked, the job stops before contacting S3 and requires a new review.
This is a preflight, not a reservation; concurrent writers or quotas may
still exhaust space.

Native transfer operations share a two-minute network deadline across the
manifest and all objects, as well as individual request timeouts. A stalled
transfer cannot publish a recovery point or expose an incomplete staged
file. The deadline does not include the initial local source copy.

### Real-provider smoke test in an isolated lab

For a disposable self-hosted provider listening on loopback HTTPS, create
a dedicated bucket whose name starts with `fixture-`. Supply test
credentials only, the trusted provider CA, and the normal native S3
destination settings. Then run:

```sh
LIGHTNAS_S3_PROVIDER_SMOKE=1 node scripts/qa-native-s3-provider.mjs
```

This writes generated fixtures under a unique prefix and checks the real
provider's bucket probe and conditional no-overwrite behavior for sequential
and concurrent requests against that one endpoint. It backs up a fixture split
across multiple objects, exports its trusted index, then hides the original
catalog and stages a byte-verified copy using only the export and the remote
objects. This does not qualify a multi-node provider or production bucket. Expect
`provider-smoke-passed` with `recovery: staged-from-export`. It removes private
local fixtures, leaves the remote objects for inspection, and does not
delete anything in the bucket. A simulated HTTPS test is not a substitute
for this provider check.

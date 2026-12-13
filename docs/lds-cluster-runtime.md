# LDS fixed-membership cluster runtime (development only)

Use explicitly selected private directories on already-mounted storage. No raw disk
commands are performed. Each configured replica node needs
its own state directory (mode 0700), distinct TLS identity, and cluster CA.
Place `ca.pem`, `cert.pem`, `key.pem` and `cluster.json` inside each directory,
owned by the service user with mode 0600. Certificates must match the endpoint
address and each pinned SHA-256 fingerprint.

Replica configuration example (replace address and pin):
```json
{"version":1,"cluster":"lab","mode":"replica","bind":"192.0.2.10","port":9443,"allowedFingerprints":["NAMESPACE_CLIENT_CERT_SHA256_FINGERPRINT"]}
```
Run `bash scripts/lds-cluster.sh /absolute/private/state serve` on each replica.

The single namespace owner uses configuration mode `namespace` and a `peers`
array of exactly 2, 3, 5, 7 or 9 entries, each with unique `id`, `domain`,
`url` (HTTPS origin), and `fingerprint` (colon-separated uppercase SHA-256).
Replica certificates and endpoints must be distinct. The configured failure
domains are operator assertions, not verified hardware isolation.

Run `bash scripts/lds-cluster.sh /absolute/private/namespace init` once.
Commands for that state directory are `mkdir /dir`, `put /dir/file` (stdin),
`get /dir/file` (stdout), `ls /dir`, `snapshot NAME`, `snapshots`,
`snapshot-get NAME /dir/file`, `scrub [cursor]`, and `repair [cursor]`.
To expose an existing immutable replicated snapshot using the native LDS FUSE
client, run:
```sh
bash scripts/lds-cluster.sh /absolute/private/namespace snapshot-serve NAME /absolute/private/namespace/mount.sock
```
In another terminal use the native `lds-mount` client with that socket and an
empty mount directory (see its usage). The socket is local and private. The
service holds the namespace lock until shutdown, so other namespace commands
cannot run concurrently. Unmount before stopping the service. The snapshot
remains read-only and reads verified replicated chunks, not a separate copy.

The wrapper holds the exclusive state directory lock. Do not open the same
metadata WAL through another process. Cluster identity, endpoints and
credentials are bound at initialization; changes require a deliberate
migration. Never remove the binding to bypass this check.

Chunk writes require a durable majority. A new two-replica namespace requires
both independent replicas for file data writes. With one down, existing data
can still be read from the other verified copy while the metadata owner is up;
an attempted data write cannot replace the committed version. Three replicas
can tolerate one replica outage for data writes. Do not change a bound
three-replica namespace to two in place; migrate deliberately instead.

Missing copies can be repaired from
verified replicas; corrupt copies are not overwritten. Mutable namespace
metadata still lives on a single owner: this is **not** metadata HA, a fully
writable FUSE filesystem, or production-qualified storage. A backup of the
metadata WAL is essential; do not store irreplaceable data in this runtime.


## Experimental writable local filesystem protocol

For disposable development data only, an explicitly opted-in owner can run:
```sh
bash scripts/lds-cluster.sh /absolute/private/namespace live-serve /absolute/private/namespace/mount.sock
```
This holds the same exclusive state lock as snapshot-serve. It exposes a private
newline-delimited JSON protocol. The native client rejects this service unless
started with explicit write opt-in. The read-only snapshot service is unchanged.

Supported mutations: exclusive create/mkdir, byte-range write (canonical base64,
128 KiB per request), truncate (64 MiB maximum file), unlink, empty rmdir and
no-replace rename. Existing-object mutations require the inode id from getattr or
create; the WAL serializer checks that id atomically so a stale request cannot
change a replacement file. Rename requires noReplace:true. Writes return success
only after chunk quorum and WAL publication; a failed response from a disconnected
client is not proof that the operation did not commit. Read and inspect the
namespace before retrying an uncertain operation. This is not POSIX open-handle
semantics, a production filesystem, or replicated metadata HA.


## Experimental writable Linux mount

With test data only, run `scripts/lds-cluster.sh STATE live-serve SOCKET`
for the configured namespace, then run
`lds-mount --experimental-write SOCKET MOUNTPOINT` as the same user.
Use a private, empty mount directory. The native client requires explicit
write opt-in and refuses to use a snapshot service in this mode. Do not mount
the same live socket twice or issue other mutations through it while mounted.

This implements owner-only file and directory creation, reads, synchronous
bounded writes and truncation. It does not implement append mode, rename or unlink through FUSE, POSIX
timestamp/mode ownership changes, or metadata failover. Unmount
before stopping the live service. The read-only snapshot command is unchanged.

## LDS workspace setup and health

After starting the replica services, add `LIGHTNAS_LDS_STATE_DIR=/absolute/private/namespace`
to the LightNAS appliance service environment (the installer reads
`/etc/lightnas/runtime.env`), then restart the appliance service. The directory and
credential files must be owned by the account running that service. Sign in as
the appliance administrator and open **LDS**. The workspace checks mutual TLS
and the configured identity of each replica without writing test data. When all
replicas pass, it allows one-time namespace initialization instead of the CLI
`init` command. The check does not certify disk durability, data integrity, or
metadata availability. No disks, other storage pools, or datasets are modified.

## Mount prerequisites

The Debian/Ubuntu one-click installer installs `fuse3`. It does not initialize a cluster or mount a namespace.

A Proxmox LXC guest shares the host kernel. Installing `fuse3` inside the
guest does not expose `/dev/fuse`: the Proxmox administrator must enable
the container's FUSE feature or run the mount test in a VM. LightNAS does
not grant its own guest permissions or modify LXC settings.

## Appliance-managed test mount

The amd64 one-click installer verifies and installs the prebuilt LDS client;
it does not install Rust or run anything from the test archive. Keep the
canonical private, initialized namespace path in `LIGHTNAS_LDS_STATE_DIR`
in `/etc/lightnas/runtime.env` so the web service and mount unit use the same
configuration. If an older lab sets that path in a web-only systemd override,
move it to the shared runtime file before trying the mount controls.

In **LDS > Writable mount (experimental)** an appliance administrator can
start and stop one fixed owner-only mount at `/mnt/lightnas-lds-live/mount`.
The private bridge socket remains in /run. The mount uses a path permitted by Ubuntu’s standard fusermount3 profile; no policy changes are required. It does not start automatically or alter snapshots.
Close open files before unmounting. A busy mount is not forcibly detached.
Keep irreplaceable data out of this experimental runtime.

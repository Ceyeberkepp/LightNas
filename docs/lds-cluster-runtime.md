# LDS fixed-membership cluster runtime (development only)

Use explicitly selected private directories on already-mounted storage. No raw disk
commands are performed. Each of three or more independent replica nodes needs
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
array of exactly 3, 5, 7 or 9 entries, each with unique `id`, `domain`,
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

Chunk writes require a durable majority. Missing copies can be repaired from
verified replicas; corrupt copies are not overwritten. Mutable namespace
metadata still lives on a single owner: this is **not** metadata HA, a fully
writable FUSE filesystem, or production-qualified storage. A backup of the
metadata WAL is essential; do not store irreplaceable data in this runtime.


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

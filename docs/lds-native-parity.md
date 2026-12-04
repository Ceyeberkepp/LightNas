# LDS native parity candidate

This adds an optional Rust P/Q erasure-coding backend to LDS, not a replacement
for LightNAS, existing filesystems or mirrored LDS namespace storage.

- One parity shard tolerates one verified missing shard; two parity shards
  tolerate any two verified missing shards. This is a stripe-level capability
  analogous to RAID 5/6 parity, **not** production RAID 5/6 disk pool support.
- Equal-size nonempty shards, 2–16 data shards, 1–2 parity shards, maximum 1 MiB
  per shard. The immutable stripe store requires an independent configured
  failure domain for each shard and every durable receipt before publication.
- Native reconstruction checks expected SHA-256 digests in the management
  adapter. Corruption becomes an erasure; missing replicas can be restored
  without overwriting corrupt/unreadable content.
- An authenticated durable metadata authority must publish stripe manifests.
  An optional namespace adapter persists stripe mappings in a separate local
  WAL before publishing file mappings. Mounting, cluster consensus and
  placement migration remain separate work. The existing mirrored path is unchanged.
- The native binary is explicitly configured using an administrator-controlled
  absolute path. No automatic compilation or fallback at runtime.
- Requests use a bounded binary frame with process deadline and output limit.
  Two concurrent native calls per adapter; no process is started on a healthy
  data read. This initial process boundary may be slower than an in-process
  implementation for small stripes. Benchmark before choosing the default.

## Build and qualify

With Rust and Cargo installed:

```sh
cargo test --locked --manifest-path native/lds-parity/Cargo.toml
cargo build --release --locked --manifest-path native/lds-parity/Cargo.toml
export LDS_PARITY_BINARY="$PWD/native/lds-parity/target/release/lds-parity"
node --test test/lds-native-parity.test.mjs test/lds-erasure-stripe.test.mjs test/lds-erasure-chunk-store.test.mjs
node scripts/bench-lds-parity.mjs
```

The benchmark compares the real native process (including framing/copies and
process launch) to a JavaScript table-based P/Q encoder on two stripe sizes.
Only promote native encoding where measured speed/CPU usage and reliability
justify it. Disk throughput, crash durability, memory under workload, non-amd64
architectures and network placement still need qualification.

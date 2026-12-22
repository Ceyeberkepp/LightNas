# Nova Engine in LightNas

LightNas runs on the shared Cyverax Nova core engine,
`@cyverax/nova-engine@0.2.1` (pin `118513c`), vendored under
`vendor/nova-engine/` (see `vendor/nova-engine/VENDOR.md` for provenance,
checksum, and the update procedure). Vendoring the compiled `dist/` keeps the
one-click installer self-contained: no registry access, no build step, no
extra operator setup.

## What is integrated

- **Runtime create-jobs queue** (`src/runtime-create-jobs.mjs`): container/VM
  creation now executes through Nova Engine's `BoundedPipeline`
  (`lightnas-runtime-create`, concurrency 4, reject backpressure) instead of
  ad-hoc `setImmediate` fan-out. The public contract is unchanged:
  - at most 4 creations run at once; a 5th concurrent submission is rejected
    immediately with HTTP 429 ("Creation task capacity reached…") — jobs are
    never silently queued behind unseen host work;
  - duplicate IDs/names still return 409, invalid tasks 400, unknown tasks 404;
  - progress/stage reporting, password redaction, warning vs success, and
    timeout→`unknown` semantics are preserved exactly.
- **Real stats**: `RuntimeCreateJobs.stats()` returns live pipeline counters
  (submitted/completed/failed/rejected/running/queued/peakQueued) plus
  retained/active job counts and the engine version. `GET /api/system`
  (system/monitoring permission) exposes them as `novaEngine`. No fabricated
  numbers — every counter comes from the running pipeline.

## Scope

Nova Engine is proprietary (see `vendor/nova-engine/LICENSE`) and is vendored
here under the owner's explicit public/proprietary decision (2026-12-21).
Nexus Workspace / NovaNexus is excluded from Nova Engine by the owner's
direction and does not integrate this package.

## Verify

```sh
node --test test/runtime-create-jobs.test.mjs test/nova-engine.test.mjs
node scripts/bench-nova-create-jobs.mjs
```

Benchmark (sandbox, Node v24.22.1, 2026-12-22, engine v0.2.1): raw
`BoundedPipeline` at concurrency 4 sustained ~186,000 jobs/s over 20,000
jobs; end-to-end create-jobs (batches of 4, respecting the 429 contract)
~5,500 jobs/s, ~181 µs/job overhead in this sandbox run. Re-run the script
for numbers on target hardware — creation itself is host-bound, the engine
overhead is negligible either way.

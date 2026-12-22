# Vendored: @cyverax/nova-engine 0.2.2

- Pin: `7744e91` (`@cyverax/nova-engine@0.2.2`, Ceyeberkepp/NovaEngine)
- Source tarball: `cyverax-nova-engine-0.2.2.tgz` (`npm pack` of a clean
  `git archive` of pin `7744e91` after `tsc` build)
  sha256 `25f5a3f3f3483a00490fc494b61e9c858ac52c3848e25155c1dc3637cbe6d059`
- Why: v0.2.2 bounds BoundedPipeline `wait`-policy waiters (`maxWaiters`,
  default = `capacity`; submits beyond it throw `QueueFullError`, stats gain
  `peakWaiting`) so total pending work is always bounded, and makes
  RateLimiter eviction fail-closed: only a fully-refilled bucket may be
  evicted, otherwise new keys are denied instead of a fresh-key flood
  resetting a victim's quota. Public contract unchanged: concurrency 4,
  5th concurrent creation → HTTP 429. LightNas create-jobs uses `reject`
  backpressure, so the waiter bound hardens the vendored engine without
  changing create-job behaviour.
- Vendored contents: `dist/` (compiled JS + types), `package.json`,
  `README.md`, `LICENSE`. TypeScript sources are not vendored; the compiled
  output is what LightNas runs, so no build step or registry access is needed
  at install time (one-click installer stays self-contained).
- License: proprietary (see `LICENSE`). Vendored into this public repository
  under the owner's explicit public/proprietary decision (Gustavo,
  2026-12-21). This does not grant any rights beyond that license.
- Scope: Nova Engine is the shared core for Cyverax Nova apps. Nexus
  Workspace / NovaNexus is excluded by the owner's direction and must not
  integrate this package.
- Update procedure: replace `dist/`, `package.json`, `README.md`, `LICENSE`
  from the new pinned tarball, update the pin + sha256 above, run
  `node --test test/runtime-create-jobs.test.mjs test/nova-engine.test.mjs`
  and `node scripts/bench-nova-create-jobs.mjs`.

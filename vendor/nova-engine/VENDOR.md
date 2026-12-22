# Vendored: @cyverax/nova-engine 0.2.1

- Pin: `118513c` (`@cyverax/nova-engine@0.2.1`, Ceyeberkepp/NovaEngine)
- Source tarball: `cyverax-nova-engine-0.2.1.tgz` (`npm pack` of a clean
  `git archive` of pin `118513c` after `tsc` build)
  sha256 `9515615f0b194e67435b605a6a85be841748e0c422bb421f5e47f7edbe7f6238`
- Why: v0.2.1 strictly bounds the rate-limiter key map and the
  BoundedPipeline queue (FIFO slot reservations; queued can never exceed
  configured capacity), directly hardening the create-jobs queue. Public
  contract unchanged: concurrency 4, 5th concurrent creation → HTTP 429.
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

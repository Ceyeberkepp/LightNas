# Vendored: @cyverax/nova-engine 0.1.0

- Pin: `b20758d` (`@cyverax/nova-engine@0.1.0`)
- Source tarball: `cyverax-nova-engine-0.1.0.tgz`
  sha256 `32d9d9be303ef934c4af845ca8c5f05a21b166bbab3e950242f8bb40126e92ae`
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

# iCloud Photos import
The existing Windows, macOS, and Linux desktop-client work should expose the same
server-side import as the LightNAS web UI. A desktop client starts and monitors
a job; it does not handle Apple credentials or relay photo bytes. The server
worker pulls originals into an approved pool and never mirrors deletions.

The first adapter is an optional locally approved iCloud Photos Downloader
integration, not an Apple API. Keep Apple verification and session refresh out
of the browser and desktop client. A protected service identity should own the
session, and the worker should have write access only to its import destination.
No provider is installed or started automatically.

Before adding UI or live jobs, wire a durable owner-authorized job service with
a disk-space gate, interruption/restart handling, explicit reauthentication,
per-asset completion evidence, and progress/error counts that don't expose
Apple account details. Run a small trial and verify its output before permitting
a full import. Do not label provider exit status as a complete library backup.

The adapter rechecks the configured provider and folders before each run. If
that setup changes, review it and authorize a new trial before importing. This
check is not a substitute for the worker’s filesystem confinement.

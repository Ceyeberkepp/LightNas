# Enterprise health reporting qualification

This branch connects the bundled reporter to the LightNAS server process.
Reporting is **off by default**. For isolated qualification, the service
environment can set `LIGHTNAS_ENTERPRISE_REPORTING=1` with an explicitly
configured, trusted HTTPS Control Center and its pinned license public key.
The reporter starts with the regular NAS server, reads only an active signed
Enterprise receipt for this instance, and rechecks entitlement before sending.
Community, Support-only and expired installations do not report.

Reports contain the agent version, a physical CPU socket count only when the
host reports bare metal, and summaries of known local services. Device names,
files, addresses, arbitrary workload names and diagnostic details are excluded.
A rejected receipt is not retried by the same reporter until the receipt changes.
The Control Center still verifies every report, including after a NAS restart.

This change does not enable reporting during installation, issue device-bound
credentials or set up a production Control Center. The reporting setting is
deliberately not seeded by the installer. Test this branch only with a
disposable appliance, test entitlements and a test Control Center.

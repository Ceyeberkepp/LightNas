# Enterprise health reporting qualification

This branch connects the bundled reporter to the LightNAS server process.
Reporting is **off by default**. The appliance administrator can opt in or
out from the existing **Software Updates & Licensing** card after activating
a signed Enterprise license against the configured, trusted HTTPS Control
Center. A saved choice overrides the service environment, including the
`LIGHTNAS_ENTERPRISE_REPORTING=1` test setting.
The reporter starts with the regular NAS server, reads only an active signed
Enterprise receipt for this instance, and rechecks entitlement before sending.
Community, Support-only and expired installations do not report.

Reports contain the agent version, a physical CPU socket count only when the
host reports bare metal, and summaries of known local services. Device names,
files, addresses, arbitrary workload names and diagnostic details are excluded.
A rejected receipt is not retried by the same reporter until the receipt changes.
The Control Center still verifies every report, including after a NAS restart.

When the device-enrollment preview is explicitly enabled, every report uses a fresh device signature derived from the same signed receipt. Missing keys stop reporting; the agent never creates a replacement identity. This does not enable reporting during installation or set up a production Control Center. The installer does not seed a reporting preference. Test this branch only with a
disposable appliance, test entitlements and a test Control Center.

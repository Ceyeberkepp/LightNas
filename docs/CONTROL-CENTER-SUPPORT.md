# Licensed support in LightNAS

The main sidebar displays Support directly below Admin Center only for a signed, unexpired paid receipt
with `features.support: true`, and a signed-in appliance administrator or
delegated software manager. The browser never receives the receipt credential.
The configured HTTPS license endpoint must be the Control Center
`/api/v1/license/verify`; the appliance derives the sibling ticket endpoint
`/api/v1/support/tickets` and refuses redirects.

Activate through Software updates and licensing. Open Support directly below Admin Center,
create a ticket with a subject, description and severity. AI review is opt-in
per ticket; the manager decides eligibility. No diagnostics are automatically
uploaded. Common-issue guides are bundled and served from a fixed allowlist.
Recent tickets are scoped by Control Center to the appliance and license.

An expired or tampered receipt disables support; online revocation or device
proof requirements may reject a ticket even while the cached receipt is valid.
Device-bound support needs a future appliance proof client. A manager outage
does not prevent local guide access while the signed receipt remains valid.

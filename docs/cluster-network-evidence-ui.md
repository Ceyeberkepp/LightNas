# Cluster network evidence panel

Keep the existing Networking page and its GET/POST /api/network routes intact. Mount
this optional panel in its own container only when a trusted cluster inventory
provider is configured and the signed-in role may view cluster inventory. The
browser must read a fixed management route; it must never choose a node address.
The appliance gateway must enforce that role before calling the local read-only
handler. Do not forward this endpoint over a public listener or route browser
credentials to the agent. Mounting the panel is not release authorization.

Close the view before the dashboard replaces its contents, on sign-out and on
role changes. Start each refresh without cached evidence. The generic dashboard
request helper interprets HTTP 428 as a storage approval flow: do not reuse that
behavior for an evidence-only view. Use a dedicated raw response reader with no
redirects or approvals. Return an unavailable state when the provider is absent;
do not fall back to scanning or to the live network mutation routes.

The browser fixture is deliberately independent of the live router. The separate
Go loopback contract runs the same UI against snapshots from the real Go handler.

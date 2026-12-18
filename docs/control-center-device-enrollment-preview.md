# Device-bound activation preview

This is a migration candidate for disposable test appliances, not a production flag to enable on an existing customer appliance. The default legacy activation path remains unchanged. Do not enable device enrollment on an installed appliance until the corresponding Control Center deployment and all the paid client transports have been qualified together.

With `LIGHTNAS_CONTROL_CENTER_DEVICE_ENROLLMENT=1` in trusted service configuration, the activation path accepts Control Center `LN-` and appliance-scoped `LA-` credentials and signs the enrollment request. The activation endpoint must be the configured HTTPS `/api/v1/license/verify` endpoint without credentials, query or fragment. The usual pinned signature, bounded response and atomic receipt replacement checks still apply. There is no unsigned retry after a rejected enrollment. An appliance-scoped grant must already match the appliance instance and its local public key.

Each appliance stores its own private Ed25519 identity in the `device-identity` directory alongside the configured license receipt (`/var/lib/lightnas/device-identity` by default). Preserve that directory in restricted appliance recovery procedures; do not copy the identity into another appliance or ISO. The public key is sent during enrollment, never the private key.

Support ticket reads and writes sign a fresh proof over the exact locally verified receipt. Missing or unsafe private keys stop bound support requests; the support path does not silently generate a replacement. Once a manager binds the appliance, disabling the flag is not an unbinding or recovery strategy. Device recovery requires an authorized manager-side process.

## Remaining production gates

- Integrate and test bound license-status, update, firmware, and Enterprise heartbeat transports against the same identity.
- Provide secure scoped-grant provisioning and trusted physical socket inventory. The preview does not invent a socket count; the manager correctly rejects capped activation that lacks it.
- Validate the exact combined candidate against real disposable Control Center and appliance instances, including activation, renewal, denial, revocation, and paid-support behavior. The unit tests use synthetic keys and a simulated HTTPS transport.
- Complete installer packaging and appliance recovery/upgrade qualification before enabling the default or releasing a production ISO.

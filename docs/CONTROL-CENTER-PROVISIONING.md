# Automatic Control Center connection for new appliances

The release owner provides a single reviewed `config/control-center.json` in
the same source revision shipped to customers. Both the one-click installer
(including Proxmox LXC) and ISO builder use it automatically. Only public
information belongs in this file:

- `version`: integer 1.
- `origin`: the customer-reachable Control Center HTTPS origin, with a
  publicly trusted TLS certificate and no path or credentials.
- `licensePublicKeyPem`: the Ed25519 public key for verifying signed license
  receipts.
- `updatePublicKeyPem`: the separate Ed25519 public key for verifying signed
  update manifests. Do not reuse the license signing key.

Create the profile on a trusted release workstation using the two **public**
PEM files exported by the Control Center operator:

```bash
python3 - "$CONTROL_CENTER_PUBLIC_ORIGIN" license-public.pem release-public.pem <<'PY'
import json, sys
from pathlib import Path
profile = {"version": 1, "origin": sys.argv[1],
           "licensePublicKeyPem": Path(sys.argv[2]).read_text(),
           "updatePublicKeyPem": Path(sys.argv[3]).read_text()}
Path("config/control-center.json").write_text(json.dumps(profile, indent=2) + "\n")
PY
```

Review and commit the profile through the normal release process. The
production release evidence gate rejects a missing or invalid profile.
For development, the profile is optional so an offline Community
installation still works. Both installers accept an explicit local profile
via `LIGHTNAS_CONTROL_CENTER_PROFILE`; ISO builds and direct installations
can also require the profile with `LIGHTNAS_REQUIRE_CONTROL_CENTER=1`.
An explicitly specified missing profile fails rather than silently falling back.

Provisioning generates `/etc/lightnas/control-center-defaults.env` and two
public PEMs in `/etc/lightnas`. Both services load publisher defaults before
local runtime and license settings. Existing defaults and manual systemd
overrides are preserved. Older installs may have intentionally blank
settings in `license.env`; an operator can remove those overrides if they
want release defaults. Rotate existing trust anchors explicitly, never by
silently replacing them.

The appliance uses the configured license verification and signed-update
manifest endpoints. It does not include a license, activate a paid edition,
or register a shared appliance identity. Enter an issued license in the
normal UI; a new appliance has its own identity. Network access to the
Control Center is needed for remote validation and update checks; an
offline Community installation must still work.

Never bundle a private signing key, the local test CA, a test LAN origin,
a license receipt, or an appliance-specific credential in customer media.
Private manager testing remains an operator-managed configuration.

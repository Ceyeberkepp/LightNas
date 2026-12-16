# LightNAS Desktop window preview

Run from a checkout with the official [Electron 45.7.0 runtime](https://releases.electronjs.org/release/v45.7.0):
`electron desktop/window/main.mjs`. The NAS server package does not depend on Electron.

Without environment variables, enter the NAS HTTPS address and share ID in the
app, then confirm the connection in the native dialog. This setup is session-only.
For a private NAS certificate, select the public PEM certificate your administrator
provided and verify its SHA-256 fingerprint in the native dialog. The chosen
certificate applies only to this connection; HTTPS hostname checks still apply.
Without a selected certificate, the app uses normal TLS trust. The NAS must support desktop pairing,
and an administrator must still approve the device. A developer can supply LIGHTNAS_DESKTOP_ORIGIN (bare HTTPS origin), LIGHTNAS_DESKTOP_SHARE
(expected receipt identity), LIGHTNAS_DESKTOP_DEVICE (approved local device
identifier), and optionally LIGHTNAS_DESKTOP_CA (trusted test CA file) in the
main process environment. Complete the request against a test NAS with the
desktop approval API enabled. Production appliance routing and approval UI
are not part of this preview. Pairing is read-only by default. Sending new files requires local confirmation
and NAS approval. Existing files are never overwritten or deleted. Credentials
remain in memory unless explicitly saved through the protected test-profile
option on supported systems. No installer, shell integration, or production usage.

For a disconnected startup smoke test with Linux Electron, run
`electron --ozone-platform=headless desktop/window/smoke.mjs`. This checks
the full logo, isolated renderer, narrow bridge, and disabled sync controls.

To exercise pairing and read-only sync through the actual Linux window, run
`electron --ozone-platform=headless test-support/desktop-window-sync-smoke.mjs`.
It starts a disposable HTTPS test NAS on loopback (requires OpenSSL) and
supplies a test folder instead of opening the native picker.

Build a private Linux x86-64 portable evaluation archive with
`bash desktop/package/linux-x64.sh electron-v45.7.0-linux-x64.zip /path/to/new-preview.tar.gz`.
The builder is offline, requires GNU coreutils/tar and unzip, and checks the
runtime against the checksum from the linked Electron release. It does not
add Electron to the appliance or include test keys, credentials or server
configuration. Extract the archive and run `LightNAS-Desktop --smoke-test` to
verify disconnected startup or `LightNAS-Desktop` to open the preview.

The same offline builder can stage Windows and macOS evaluation bundles on
Linux, using the matching official Electron 45.7.0 ZIP:
- `bash desktop/package/portable.sh win-x64 electron-v45.7.0-win32-x64.zip new-preview.zip`
- `bash desktop/package/portable.sh mac-arm64 electron-v45.7.0-darwin-arm64.zip new-preview.tar.gz`

Targets also include `win-arm64` and `mac-x64` for Windows ARM and Intel Macs.
Windows archive builds use Python 3 in addition to the base build tools. The macOS
archive preserves the original Electron.app without editing its contents.
These are private portable archives, not native or signed installers. Launch
and sync still need verification on the matching Windows and macOS systems.

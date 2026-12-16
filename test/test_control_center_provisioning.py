"""Both installer paths share the publisher profile and public trust anchors."""
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/provision-control-center.py"


def test_key(value):
    der = bytes.fromhex("302a300506032b6570032100") + bytes([value]) * 32
    return "-----BEGIN PUBLIC KEY-----\n" + base64.b64encode(der).decode() + "\n-----END PUBLIC KEY-----\n"


class ProvisioningTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.path = self.root / "profile.json"
        self.target = self.root / "target"
        self.config = self.target / "etc/lightnas"
        self.profile = {"version": 1, "origin": "https://control.example.org",
                        "licensePublicKeyPem": test_key(1), "updatePublicKeyPem": test_key(2)}

    def run_profile(self, profile=True, required=False):
        if profile:
            self.path.write_text(json.dumps(self.profile))
        return subprocess.run([sys.executable, str(SCRIPT), "--profile", str(self.path),
                               "--target", str(self.target)] + (["--required"] if required else []),
                              capture_output=True, text=True)

    def test_fresh_install_and_iso_staging(self):
        self.assertEqual(self.run_profile(required=True).returncode, 0)
        env = (self.config / "control-center-defaults.env").read_text()
        self.assertIn("LIGHTNAS_LICENSE_SERVER_URL=https://control.example.org/api/v1/license/verify\n", env)
        self.assertIn("LIGHTNAS_UPDATE_MANIFEST_URL=https://control.example.org/api/v1/updates/manifest\n", env)
        for kind in ("license", "update"):
            path = self.config / f"publisher-{kind}-public.pem"
            self.assertEqual(path.read_text(), self.profile[f"{kind}PublicKeyPem"])
            self.assertEqual(path.stat().st_mode & 0o777, 0o644)
        self.assertFalse((self.target / "var/lib/lightnas").exists())

    def test_preserve_existing_manual_and_publisher_configuration(self):
        self.config.mkdir(parents=True)
        manual = self.config / "license.env"
        manual.write_text("LIGHTNAS_LICENSE_SERVER_URL=https://192.168.0.105:8443/api/v1/license/verify\n")
        self.assertEqual(self.run_profile().returncode, 0)
        original = (self.config / "control-center-defaults.env").read_text()
        self.profile["origin"] = "https://new.example.org"
        self.assertEqual(self.run_profile().returncode, 0)
        self.assertEqual((self.config / "control-center-defaults.env").read_text(), original)
        self.assertIn("192.168.0.105", manual.read_text())

    def test_upgrade_untouched_legacy_defaults(self):
        self.config.mkdir(parents=True)
        manual = self.config / "license.env"
        manual.write_text("# Future LightNAS Pro/Enterprise verification.\n"
                          "# Set the HTTPS verification endpoint when your licensing/auth server is ready.\n"
                          "LIGHTNAS_LICENSE_SERVER_URL=\n"
                          "LIGHTNAS_LICENSE_PUBLIC_KEY_FILE=/etc/lightnas/license-public.pem\n")
        manual.chmod(0o640)
        self.assertEqual(self.run_profile().returncode, 0)
        self.assertNotIn("LIGHTNAS_LICENSE_SERVER_URL=", manual.read_text())
        self.assertEqual(manual.stat().st_mode & 0o777, 0o640)
        migrated = manual.read_bytes()
        self.assertEqual(self.run_profile().returncode, 0)
        self.assertEqual(manual.read_bytes(), migrated)

    def test_matching_defaults_repair_missing_keys_without_touching_local_override(self):
        self.assertEqual(self.run_profile().returncode, 0)
        defaults = self.config / "control-center-defaults.env"
        original = defaults.read_bytes()
        (self.config / "publisher-license-public.pem").unlink()
        (self.config / "publisher-update-public.pem").unlink()
        manual = self.config / "license.env"
        manual.write_text("LIGHTNAS_LICENSE_SERVER_URL=https://private.example.org/api/v1/license/verify\n")
        result = self.run_profile()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("repaired missing", result.stdout)
        self.assertEqual(defaults.read_bytes(), original)
        for kind in ("license", "update"):
            self.assertEqual((self.config / f"publisher-{kind}-public.pem").read_text(), self.profile[f"{kind}PublicKeyPem"])
        self.assertIn("private.example.org", manual.read_text())

    def test_conflicting_key_stops_repair_before_writing_the_missing_key(self):
        self.assertEqual(self.run_profile().returncode, 0)
        conflicting = self.config / "publisher-update-public.pem"
        conflicting.write_text(test_key(3))
        missing = self.config / "publisher-license-public.pem"
        missing.unlink()
        self.assertNotEqual(self.run_profile().returncode, 0)
        self.assertEqual(conflicting.read_text(), test_key(3))
        self.assertFalse(missing.exists())

    def test_custom_defaults_do_not_get_publisher_keys(self):
        self.config.mkdir(parents=True)
        custom = self.config / "control-center-defaults.env"
        custom.write_text("LIGHTNAS_LICENSE_SERVER_URL=https://private.example.org/api/v1/license/verify\n")
        self.assertEqual(self.run_profile().returncode, 0)
        self.assertFalse((self.config / "publisher-update-public.pem").exists())
        self.assertIn("private.example.org", custom.read_text())

    def test_symlink_etc_is_rejected_without_writing(self):
        self.target.mkdir()
        outside = self.root / "outside"
        outside.mkdir()
        (self.target / "etc").symlink_to(outside, target_is_directory=True)
        self.assertNotEqual(self.run_profile().returncode, 0)
        self.assertEqual(list(outside.iterdir()), [])

    def test_missing_profile_is_allowed_only_for_development(self):
        self.assertEqual(self.run_profile(profile=False).returncode, 0)
        self.assertNotEqual(self.run_profile(profile=False, required=True).returncode, 0)
        self.assertFalse(self.config.exists())

    def test_reject_untrusted_origins(self):
        for origin in ["http://control.example.org", "https://192.168.0.105:8443",
                       "https://127.0.0.1", "https://manager.local", "https://user@control.example.org",
                       "https://control.example.org/path", "https://control.example.org?secret=1"]:
            with self.subTest(origin=origin):
                self.profile["origin"] = origin
                self.assertNotEqual(self.run_profile().returncode, 0)
                self.assertFalse(self.config.exists())

    def test_reject_shared_or_invalid_keys_and_secrets(self):
        for value in [test_key(1), "-----BEGIN PRIVATE KEY-----\nAAA=\n-----END PRIVATE KEY-----",
                      "not a PEM"]:
            self.profile["updatePublicKeyPem"] = value
            self.assertNotEqual(self.run_profile().returncode, 0)
            self.assertFalse(self.config.exists())
        self.profile["updatePublicKeyPem"] = test_key(2)
        self.profile["licenseKey"] = "not allowed in a public image"
        self.assertNotEqual(self.run_profile().returncode, 0)

    def test_refuse_conflicting_preexisting_trust_anchor(self):
        self.config.mkdir(parents=True)
        key = self.config / "publisher-license-public.pem"
        key.write_text(test_key(3))
        self.assertNotEqual(self.run_profile().returncode, 0)
        self.assertEqual(key.read_text(), test_key(3))
        self.assertFalse((self.config / "control-center-defaults.env").exists())

    def test_both_installers_load_defaults_before_local_overrides(self):
        for path in ("install.sh", "iso/build.sh"):
            with self.subTest(path=path):
                script = (ROOT / path).read_text()
                self.assertIn("provision-control-center.py", script)
                self.assertEqual(script.count("EnvironmentFile=-/etc/lightnas/control-center-defaults.env\n"
                                              "EnvironmentFile=-/etc/lightnas/runtime.env\n"
                                              "EnvironmentFile=-/etc/lightnas/license.env"), 2)
        native = (ROOT / "scripts/lightnas-native-install.sh").read_text()
        self.assertIn("--exclude='/var/lib/lightnas/state.json*'", native)
        self.assertIn("--exclude='/var/lib/lightnas/license-receipt.json*'", native)


if __name__ == "__main__":
    unittest.main()

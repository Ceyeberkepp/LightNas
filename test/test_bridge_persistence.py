"""Reboot-proof LAN bridge: persistent profiles, inherited IP config,
activation under the checkpoint, and boot-time topology detection/repair.

NetworkManager is mocked as a small state machine; no host network, guest
or live LightNAS instance is touched.
"""
import importlib.util
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "lightnas_host_agent_bridge_test", ROOT / "scripts" / "lightnas-host-agent.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class FakeNmcli:
    """Records nmcli calls and answers profile/device reads from state."""

    def __init__(self, active_profile="Wired connection 1", profile_fields=None,
                 fail_slave_add=False, autoconnect_readback="yes"):
        self.calls = []
        self.active_profile = active_profile
        self.profile_fields = profile_fields or {}
        self.fail_slave_add = fail_slave_add
        self.autoconnect_readback = autoconnect_readback
        self.created = {}

    def __call__(self, args, timeout=30, check=True):
        self.calls.append(list(args))
        joined = " ".join(args)
        if args[:2] == ["nmcli", "-t"] and "device" in args and "status" in args:
            if self.active_profile:
                return f"eth0:ethernet:connected:{self.active_profile}"
            return "eth0:ethernet:disconnected:"
        if "connection" in args and "show" in args:
            profile = args[-1]
            if "-t" in args:
                fields = args[args.index("-f") + 1].split(",")
                if profile in self.created:
                    values = {
                        "connection.autoconnect": self.autoconnect_readback,
                        "connection.interface-name": self.created[profile],
                    }
                    return ":".join(values.get(field, "") for field in fields)
                return ":".join(self.profile_fields.get(field, "") for field in fields)
            # Plain `connection show <profile>`: non-empty means it exists.
            return "connection.id: " + profile if profile in self.created else ""
        if args[:3] == ["nmcli", "connection", "add"]:
            con_name = args[args.index("con-name") + 1]
            ifname = args[args.index("ifname") + 1]
            if self.fail_slave_add and "bridge-slave" in args:
                raise RuntimeError("injected slave profile failure")
            self.created[con_name] = ifname
            return ""
        return ""

    def add_args(self, kind):
        for call in self.calls:
            if call[:3] == ["nmcli", "connection", "add"] and kind in call:
                return call
        return None

    def setting(self, call, key):
        return call[call.index(key) + 1] if key in call else None


class BridgeCreateTests(unittest.TestCase):
    def setUp(self):
        self.original_run = host.run
        self.original_mac = host._uplink_mac
        host._uplink_mac = lambda device: "aa:bb:cc:dd:ee:ff"

    def tearDown(self):
        host.run = self.original_run
        host._uplink_mac = self.original_mac

    def test_static_uplink_config_is_inherited_and_persisted(self):
        fake = FakeNmcli(profile_fields={
            "ipv4.method": "manual",
            "ipv4.addresses": "192.168.1.25/24",
            "ipv4.gateway": "192.168.1.1",
            "ipv4.dns": "192.168.1.1,1.1.1.1",
            "ipv4.routes": "10.0.0.0/8 192.168.1.254 100",
            "ipv6.method": "auto",
        })
        host.run = fake
        result = host.create_lan_bridge("lnbr0", "eth0")

        bridge = fake.add_args("bridge")
        slave = fake.add_args("bridge-slave")
        self.assertIsNotNone(bridge)
        self.assertIsNotNone(slave)
        for call in (bridge, slave):
            self.assertEqual(fake.setting(call, "connection.autoconnect"), "yes")
            self.assertEqual(
                fake.setting(call, "connection.autoconnect-priority"), "100")
        self.assertEqual(fake.setting(bridge, "bridge.stp"), "no")
        self.assertEqual(fake.setting(bridge, "ipv4.method"), "manual")
        self.assertEqual(fake.setting(bridge, "ipv4.addresses"), "192.168.1.25/24")
        self.assertEqual(fake.setting(bridge, "ipv4.gateway"), "192.168.1.1")
        self.assertEqual(fake.setting(bridge, "ipv4.dns"), "192.168.1.1,1.1.1.1")
        self.assertEqual(
            fake.setting(bridge, "ipv4.routes"), "10.0.0.0/8 192.168.1.254 100")
        self.assertEqual(fake.setting(bridge, "ipv6.method"), "auto")
        self.assertEqual(
            fake.setting(bridge, "ethernet.cloned-mac-address"), "aa:bb:cc:dd:ee:ff")
        # Standalone uplink profile must not steal the NIC back at boot.
        self.assertIn(
            ["nmcli", "connection", "modify", "Wired connection 1",
             "connection.autoconnect", "no"], fake.calls)
        # Bridge and slave are activated now, not left for a manual step.
        ups = [call[-1] for call in fake.calls
               if call[:1] == ["nmcli"] and "up" in call]
        self.assertEqual(ups, ["lnbr0", "lnbr0-eth0"])
        self.assertTrue(result["activated"])
        self.assertTrue(result["persistent"])
        self.assertEqual(result["inheritedProfile"], "Wired connection 1")
        self.assertTrue(result["clonedMac"])

    def test_dhcp_uplink_inherits_auto_without_stale_addresses(self):
        fake = FakeNmcli(profile_fields={
            "ipv4.method": "auto",
            "ipv4.addresses": "192.168.1.50/24",
            "ipv4.gateway": "192.168.1.1",
            "ipv6.method": "auto",
            "ipv6.addresses": r"2001\:db8\:\:5/64",
        })
        host.run = fake
        host.create_lan_bridge("lnbr0", "eth0")
        bridge = fake.add_args("bridge")
        self.assertEqual(fake.setting(bridge, "ipv4.method"), "auto")
        self.assertNotIn("ipv4.addresses", bridge)
        self.assertNotIn("ipv4.gateway", bridge)
        self.assertNotIn("ipv6.addresses", bridge)

    def test_no_active_profile_defaults_to_dhcp(self):
        fake = FakeNmcli(active_profile="")
        host.run = fake
        result = host.create_lan_bridge("lnbr0", "eth0")
        bridge = fake.add_args("bridge")
        self.assertEqual(fake.setting(bridge, "ipv4.method"), "auto")
        self.assertIsNone(result["inheritedProfile"])
        self.assertFalse(any("modify" in call for call in fake.calls))

    def test_reserved_legacy_nat_names_are_rejected_before_any_write(self):
        fake = FakeNmcli()
        host.run = fake
        for name in ("lightnas0", "lxcbr0", "docker0", "lo"):
            with self.assertRaisesRegex(ValueError, "reserved"):
                host.create_lan_bridge(name, "eth0")
        self.assertEqual(fake.calls, [])

    def test_slave_failure_removes_orphan_bridge_profile(self):
        fake = FakeNmcli(fail_slave_add=True)
        host.run = fake
        with self.assertRaisesRegex(RuntimeError, "injected slave"):
            host.create_lan_bridge("lnbr0", "eth0")
        self.assertIn(
            ["nmcli", "connection", "delete", "lnbr0"], fake.calls)

    def test_unpersisted_autoconnect_fails_closed(self):
        fake = FakeNmcli(autoconnect_readback="no")
        host.run = fake
        with self.assertRaisesRegex(RuntimeError, "did not persist autoconnect"):
            host.create_lan_bridge("lnbr0", "eth0")

    def test_terse_split_unescapes_ipv6_colons(self):
        self.assertEqual(
            host._split_nmcli_terse(r"manual:2001\:db8\:\:5/64:yes"),
            ["manual", "2001:db8::5/64", "yes"])


class BootScriptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.script = (ROOT / "scripts" / "configure-appliance-network.sh").read_text()

    def extract(self, function):
        match = re.search(rf"^{function}\(\) \{{.*?^\}}", self.script,
                          re.MULTILINE | re.DOTALL)
        self.assertIsNotNone(match, f"{function} must exist")
        return match.group(0)

    def run_bash(self, body):
        return subprocess.run(["bash", "-c", body], text=True,
                              capture_output=True, timeout=30)

    def test_bridge_port_ignores_guest_ports(self):
        with tempfile.TemporaryDirectory() as tmp:
            brif = Path(tmp, "lnbr0", "brif")
            brif.mkdir(parents=True)
            for port in ("veth123", "tap0", "eth0"):
                (brif / port).mkdir()
                Path(tmp, port).mkdir(exist_ok=True)
            body = f"""
set -Eeuo pipefail
SYSFS_NET={tmp}
{self.extract('bridge_port_for')}
bridge_port_for lnbr0
"""
            result = self.run_bash(body)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), "eth0")

    def test_bridge_with_only_guest_ports_has_no_uplink(self):
        with tempfile.TemporaryDirectory() as tmp:
            brif = Path(tmp, "lnbr0", "brif")
            brif.mkdir(parents=True)
            (brif / "veth123").mkdir()
            body = f"""
set -Eeuo pipefail
SYSFS_NET={tmp}
{self.extract('bridge_port_for')}
if bridge_port_for lnbr0; then exit 20; fi
"""
            result = self.run_bash(body)
            self.assertEqual(result.returncode, 0, result.stderr)

    def repair_body(self, tmp, autoconnect):
        Path(tmp, "eth0").mkdir(exist_ok=True)
        return f"""
set -Eeuo pipefail
SYSFS_NET={tmp}
previous_mode=bridge
previous_bridge=lnbr0
previous_uplink=eth0
nmcli() {{
  echo "NMCLI $*" >> {tmp}/nmcli.log
  if [[ "$*" == *"connection.autoconnect connection show"* ]]; then
    printf '%s\\n' "{autoconnect}"
  fi
}}
{self.extract('repair_confirmed_bridge')}
repair_confirmed_bridge
cat {tmp}/nmcli.log
"""

    def test_repair_reactivates_only_confirmed_autoconnect_bridge(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = self.run_bash(self.repair_body(tmp, "yes"))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("connection up lnbr0", result.stdout)
            self.assertIn("connection up lnbr0-eth0", result.stdout)
            # Repair never creates or modifies profiles.
            self.assertNotIn("connection add", result.stdout)
            self.assertNotIn("connection modify", result.stdout)

    def test_repair_refuses_when_autoconnect_was_turned_off(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = self.run_bash(self.repair_body(tmp, "no"))
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("connection up", result.stdout)

    def test_boot_detection_is_name_agnostic_and_honest(self):
        self.assertIn('"${SYSFS_NET}/${default_dev}/bridge"', self.script)
        self.assertIn("bridge-uplink-missing", self.script)
        self.assertIn("LIGHTNAS_LAN_BRIDGE=%s", self.script)
        # Managed container pool state is recorded for bridge mode too.
        self.assertIn('derive_managed_lan_pool "${default_dev}"', self.script)
        # Automatic physical cutover remains forbidden.
        self.assertIn("physical-bridge-approval-required", self.script)


if __name__ == "__main__":
    unittest.main()

import importlib.util
import json
import signal
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

PATH = Path(__file__).resolve().parents[1] / "scripts" / "hardware-qualification.py"
SPEC = importlib.util.spec_from_file_location("qualification", PATH)
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)


class QualificationTests(unittest.TestCase):
    def test_runtime_identity_and_no_fallback(self):
        for expected, actual in probe.NODE_ARCH.items():
            run = Mock(return_value=subprocess.CompletedProcess([], 0, json.dumps({"arch":actual,"version":"22.1.0"})))
            self.assertEqual(probe.runtime(expected, run)["status"], "execution-passed")
        self.assertEqual(probe.runtime("arm64", run)["status"], "architecture-mismatch")

    def test_old_cpu_error_is_distinct(self):
        run = Mock(return_value=subprocess.CompletedProcess([], -signal.SIGILL, ""))
        self.assertEqual(probe.runtime("i386", run), {"status":"illegal-instruction"})

    def test_missing_runtime_and_old_version(self):
        self.assertEqual(probe.runtime("amd64", Mock(side_effect=FileNotFoundError)), {"status":"not-installed"})
        run = Mock(return_value=subprocess.CompletedProcess([], 0, '{"arch":"x64","version":"20.5.1"}'))
        self.assertEqual(probe.runtime("amd64", run)["status"], "version-too-old")

    def test_missing_or_inaccessible_devices_do_not_disqualify_storage(self):
        with patch.object(probe.os, "stat", side_effect=FileNotFoundError(2, "missing")):
            self.assertEqual(probe.device("/dev/kvm", True), "not-exposed")
        with patch.object(probe.os, "stat", side_effect=PermissionError(13, "denied")):
            self.assertEqual(probe.device("/dev/fuse"), "access-denied")

    def test_kvm_probe_only_reads_api_version(self):
        with patch.object(probe.os, "stat", return_value=Mock(st_mode=0o020600)), \
             patch.object(probe.os, "open", return_value=9), \
             patch.object(probe.fcntl, "ioctl", return_value=12) as ioctl, \
             patch.object(probe.os, "close") as close:
            self.assertEqual(probe.device("/dev/kvm", True), "accessible")
        ioctl.assert_called_once_with(9, probe.KVM_GET_API_VERSION, 0)
        close.assert_called_once_with(9)


    def test_cli_reports_observations_without_claiming_a_hardware_pass(self):
        run = subprocess.run([sys.executable, str(PATH)], check=True, text=True,
                             capture_output=True, timeout=10)
        report = json.loads(run.stdout)
        self.assertEqual(report["qualification"], "preflight-only")
        self.assertIn("architecture", report)
        self.assertIn("status", report["node"])
        self.assertIn("kvm", report)
        self.assertIn("fuse", report)

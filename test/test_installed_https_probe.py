"""Regression tests for the offline installed-appliance smoke harness."""
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.error


spec = importlib.util.spec_from_file_location(
    "iso_install_probe", Path(__file__).with_name("iso-qemu-install.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class Response(io.BytesIO):
    status = 200


class InstalledHttpsProbeTests(unittest.TestCase):
    def test_installed_console_is_captured_without_a_pty_reader(self):
        with tempfile.TemporaryDirectory() as scratch:
            log = Path(scratch) / "serial.log"
            child = probe.spawn_installed_qemu(
                [sys.executable, "-c", "import sys; sys.stdout.write('a'*262144+'-serial-end'); sys.stderr.write('-stderr-end')"], log)
            try:
                self.assertEqual(child.wait(timeout=5), 0)
                self.assertIn("-serial-end", probe.tail(log))
                self.assertIn("-stderr-end", probe.tail(log))
            finally:
                probe.stop_installed_qemu(child)

    def test_http_errors_and_non_lightnas_responses_never_pass(self):
        with tempfile.TemporaryDirectory() as scratch, patch.object(probe.urllib.request, "build_opener") as opener:
            log = Path(scratch) / "serial.log"
            log.write_text("fixture boot journal")
            child = probe.spawn_installed_qemu([sys.executable, "-c", "import time; time.sleep(4)"], log.with_suffix(".child"))
            try:
                opener.return_value.open.side_effect = urllib.error.HTTPError("https://127.0.0.1/", 503, "not ready", {}, None)
                with self.assertRaisesRegex(RuntimeError, r"(?s)HTTP 503.*fixture boot journal"):
                    probe.verify_https(child, log, timeout=.08, retry_delay=.01)
                opener.return_value.open.side_effect = lambda *_args,**_kw: Response(b'{"some":"other service"}')
                with self.assertRaisesRegex(RuntimeError, "without a LightNAS readiness response"):
                    probe.verify_https(child, log, timeout=.08, retry_delay=.01)
            finally:
                probe.stop_installed_qemu(child)

    def test_correct_readiness_allows_success(self):
        with tempfile.TemporaryDirectory() as scratch, patch.object(probe.urllib.request, "build_opener") as opener:
            log = Path(scratch) / "serial.log"
            child = probe.spawn_installed_qemu([sys.executable, "-c", "import time; time.sleep(4)"], log)
            try:
                opener.return_value.open.return_value = Response(b'{"version":"0.12.0","setupRequired":false}')
                probe.verify_https(child, log, timeout=1)
                self.assertIn("/api/status", opener.return_value.open.call_args.args[0])
            finally:
                probe.stop_installed_qemu(child)


if __name__ == '__main__':
    unittest.main()

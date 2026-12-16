from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import runpy
import unittest
import urllib.error

try:
    import pexpect  # noqa: F401; prerequisite available exactly on the ISO runner
except ModuleNotFoundError as exc:
    raise unittest.SkipTest("the ISO runner provides pexpect") from exc

MODULE = runpy.run_path(str(Path(__file__).with_name('iso-qemu-install.py')))


class SerialCaptureTest(unittest.TestCase):
    def test_https_failure_retains_actual_child_output(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / 'serial.log'
            child, log = MODULE['spawn_qemu'](
                ['/bin/sh','-c','printf "fixture: boot reached the service manager\\n"; sleep 2'], path)
            try:
                with patch('urllib.request.urlopen', side_effect=urllib.error.URLError('fixture connection refused')):
                    with self.assertRaisesRegex(RuntimeError, 'fixture connection refused.*Console: fixture: boot reached'):
                        MODULE['verify_https'](child,path,timeout=0.5)
            finally:
                child.terminate(force=True)
                log.close()
            self.assertIn('service manager',path.read_text())

    def test_serial_drain_is_bounded_when_guest_is_noisy(self):
        class Noisy:
            def __init__(self): self.sizes = []
            def read_nonblocking(self,size,timeout):
                if timeout != 0: raise AssertionError('console read can block')
                self.sizes.append(size)
                return 'x'*size
        child = Noisy()
        MODULE['drain_installed_console'](child,budget=8201)
        self.assertEqual(child.sizes,[4096,4096,9])

    def test_screen_capture_ignores_monitor_event_and_keeps_serial(self):
        import json
        from unittest.mock import MagicMock
        with TemporaryDirectory() as temp:
            root = Path(temp)
            serial = root / "boot.log"
            serial.write_text("fixture boot")
            evidence = root / "diagnostics"
            monitor = MagicMock()
            stream = monitor.makefile.return_value.__enter__.return_value
            stream.readline.side_effect = [
                b'{"QMP":{}}\n', b'{"event":"RESET"}\n',
                b'{"return":{}}\n', b'{"return":{}}\n',
            ]

            def write(payload):
                request = json.loads(payload)
                if request["execute"] == "screendump":
                    dest = Path(request["arguments"]["filename"])
                    self.assertEqual(dest.parent, evidence)
                    dest.write_bytes(b"P6\n1 1\n255\n\x00\x00\xff")

            stream.write.side_effect = write
            with patch("socket.socket") as make_socket:
                make_socket.return_value.__enter__.return_value = monitor
                MODULE["save_boot_evidence"](root / "monitor.sock", serial, evidence)
            self.assertEqual((evidence / "installed-boot-serial.log").read_text(), "fixture boot")
            self.assertTrue((evidence / "installed-boot.ppm").read_bytes().startswith(b"P6\n"))
            monitor.settimeout.assert_called_once_with(3)

    def test_missing_monitor_does_not_remove_serial_evidence(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            serial = root / "boot.log"
            serial.write_text("fixture boot")
            evidence = root / "diagnostics"
            with patch("socket.socket", side_effect=PermissionError("fixture socket denied")):
                with self.assertRaises(PermissionError):
                    MODULE["save_boot_evidence"](root / "monitor.sock", serial, evidence)
            self.assertEqual((evidence / "installed-boot-serial.log").read_text(), "fixture boot")
            self.assertFalse((evidence / "installed-boot.ppm").exists())

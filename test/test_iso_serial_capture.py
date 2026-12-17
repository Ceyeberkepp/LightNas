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


    def test_fixture_boot_probe_is_syntactically_valid_and_scoped(self):
        import base64
        import re
        import subprocess
        from unittest.mock import Mock
        child = Mock()
        child.match.group.return_value = '0'
        child.before = 'LIGHTNAS_CI_PROBE_STAGE:133'
        MODULE['stage_boot_probe'](child)
        command, = child.sendline.call_args.args
        subprocess.run(['/bin/bash','-n'], input=command, text=True, check=True)
        self.assertIn('PARTLABEL -o value /dev/vda3', command)
        self.assertIn('= "lightnas-ci"', command)
        self.assertIn('"$units/timers.target.wants/lightnas-ci-boot-probe.timer"', command)
        self.assertNotIn('LIGHTNAS_CI_PROBE_STAGE:133', command)
        self.assertNotIn('\n', command)
        service, timer, classifier = [base64.b64decode(x).decode() for x in re.findall(
            r'printf %s (\S+) \| base64 -d', command)]
        self.assertIn('TTYPath=/dev/ttyS0', service)
        self.assertIn('https://127.0.0.1:3080/', service)
        self.assertNotIn('journalctl', service)
        self.assertNotIn('systemctl restart', service)
        self.assertIn('OnBootSec=90s', timer)
        self.assertIn('lightnas-ci-boot-probe.py', service)
        self.assertIn('--unit=lightnas.service', classifier)

    def test_fixture_boot_probe_rejects_success_without_the_computed_marker(self):
        from unittest.mock import Mock
        child = Mock()
        child.match.group.return_value = '0'
        child.before = 'fixture shell echoed the request'
        with self.assertRaisesRegex(RuntimeError, 'did not install'):
            MODULE['stage_boot_probe'](child)

    def test_service_failure_tags_do_not_expose_journal_details(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest.mock import Mock
        scope = {"__name__": "fixture"}
        exec(MODULE["BOOT_PROBE_CLASSIFIER"], scope)
        prompt = b"Error [ERR_MODULE_NOT_FOUND]: Cannot find package /fixture/private-name\nEACCES token=fixture-only\n"
        out = StringIO()
        with redirect_stdout(out), patch("subprocess.run", return_value=Mock(stdout=prompt)) as run:
            scope["main"]()
        self.assertEqual(out.getvalue(), "CI_BOOT_ERROR_CLASSES=MODULE_NOT_FOUND,PERMISSION_DENIED\n")
        self.assertIn("--lines=80", run.call_args.args[0])
        self.assertEqual(run.call_args.kwargs["timeout"], 5)

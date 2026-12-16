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

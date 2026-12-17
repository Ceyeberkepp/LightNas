import subprocess
import unittest
from pathlib import Path


class RedactedInstallerExitTest(unittest.TestCase):
    def record(self, *values):
        wizard = Path(__file__).resolve().parents[1] / 'scripts/lightnas-native-wizard.sh'
        return subprocess.check_output(
            ['bash','-c','source "$1"; shift; graphical_exit_record "$@"',
             'fixture',str(wizard),*values],text=True)

    def test_redacted_password_stage_can_be_shared(self):
        self.assertEqual(self.record('143','unrecorded','Administrator'),
                         'version=1 xinit=143 state=unrecorded last_page=Administrator next=keyboard\n')

    def test_redacted_interrupted_disk_work_requires_inspection(self):
        self.assertEqual(self.record('1','started','Install'),
                         'version=1 xinit=1 state=started last_page=Install next=inspect\n')

    def test_unexpected_marker_content_is_never_emitted(self):
        values = ('999','operator=example@example.test','Administrator\npassword=private')
        self.assertEqual(self.record(*values),
                         'version=1 xinit=unknown state=unrecorded last_page=unknown next=keyboard\n')

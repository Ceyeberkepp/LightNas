import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest

SUPPORT = Path(__file__).resolve().parents[1] / 'test-support'
sys.path.insert(0, str(SUPPORT))
from signed_release_switch import ReleaseSwitch


class SwitchRehearsal(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for label in ('blue', 'green'):
            slot = self.root / 'slots' / label
            slot.mkdir(parents=True)
            (slot / 'app.txt').write_text(label)
        (self.root / 'active').symlink_to('slots/blue')
        self.data = self.root / 'data.txt'
        self.data.write_text('existing appliance data')
        self.checked = []

    def verify(self, path):
        self.assertEqual((self.root / 'active').resolve(), path)
        self.assertEqual(self.data.read_text(), 'existing appliance data')
        self.checked.append((path / 'app.txt').read_text())

    def test_healthy_candidate_commits_and_a_restart_does_not_revert_it(self):
        self.assertEqual(ReleaseSwitch(self.root, self.verify).try_candidate('slots/green'), 'slots/green')
        self.assertEqual(self.checked, ['green'])
        self.assertIsNone(ReleaseSwitch(self.root, self.verify).recover_if_pending())
        self.assertEqual(os.readlink(self.root / 'active'), 'slots/green')

    def test_failed_health_check_restores_and_checks_previous(self):
        def verify(path):
            self.verify(path)
            if path.name == 'green':
                raise RuntimeError('fixture failed health check')
        with self.assertRaisesRegex(RuntimeError, 'fixture failed'):
            ReleaseSwitch(self.root, verify).try_candidate('slots/green')
        self.assertEqual(self.checked, ['green', 'blue'])
        self.assertFalse((self.root / 'pending.json').exists())

    def test_killed_writer_recovers_previous_in_new_process(self):
        code = """
import os, signal, sys
from signed_release_switch import ReleaseSwitch
def interrupt(path):
    os.kill(os.getpid(), signal.SIGKILL)
ReleaseSwitch(sys.argv[1], interrupt).try_candidate('slots/green')
"""
        result = subprocess.run([sys.executable, '-c', code, str(self.root)],
                                env={**os.environ, 'PYTHONPATH': str(SUPPORT)}, timeout=5)
        self.assertEqual(result.returncode, -signal.SIGKILL)
        self.assertTrue((self.root / 'pending.json').is_file())
        self.assertEqual(os.readlink(self.root / 'active'), 'slots/green')
        fresh_process = ReleaseSwitch(self.root, self.verify)
        with self.assertRaisesRegex(RuntimeError, 'Recover the interrupted update'):
            fresh_process.try_candidate('slots/blue')
        self.assertEqual(fresh_process.recover_if_pending(), 'slots/blue')
        self.assertIsNone(fresh_process.recover_if_pending())
        self.assertEqual(self.checked,['blue'])

    def test_second_writer_is_refused_during_trial(self):
        def verify(path):
            with self.assertRaisesRegex(RuntimeError, 'already running'):
                ReleaseSwitch(self.root,self.verify).recover_if_pending()
            self.verify(path)
        ReleaseSwitch(self.root,verify).try_candidate('slots/green')
        self.assertEqual(self.checked,['green'])

    def test_invalid_slot_refused_without_publication(self):
        with self.assertRaises(ValueError):
            ReleaseSwitch(self.root,self.verify).try_candidate('../other')
        self.assertEqual(os.readlink(self.root / 'active'), 'slots/blue')
        self.assertFalse((self.root / 'pending.json').exists())

    def test_failed_recovery_retains_record_for_next_attempt(self):
        def down(path):
            raise RuntimeError('startup failed')
        with self.assertRaisesRegex(RuntimeError, 'startup failed'):
            ReleaseSwitch(self.root,down).try_candidate('slots/green')
        self.assertEqual(os.readlink(self.root / 'active'),'slots/blue')
        self.assertTrue((self.root / 'pending.json').is_file())
        self.assertEqual(ReleaseSwitch(self.root,self.verify).recover_if_pending(),'slots/blue')
        self.assertFalse((self.root / 'pending.json').exists())


if __name__ == '__main__':
    unittest.main()

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import lds_mount_control as lds


class MountControlTest(unittest.TestCase):
    def test_no_caller_supplied_paths_or_arbitrary_units(self):
        with patch.object(lds, "command") as cmd:
            with self.assertRaises(ValueError):
                lds.change({"operation": "mount", "binding": "a"*64, "mountPoint": "/var"})
            with self.assertRaises(ValueError):
                lds.change({"operation": "mount", "binding": "a"*63+"\n"})
            with self.assertRaises(ValueError):
                lds.change({"operation": "restart", "unit": "ssh"})
        cmd.assert_not_called()

    def test_normal_unmount_stops_bridge_only_after_unmount(self):
        with patch.object(lds, "mounted", side_effect=["mounted", "unmounted", "unmounted"]), \
                patch.object(lds, "readiness_issue", return_value=None), patch.object(lds, "command", return_value="loaded") as cmd:
            self.assertEqual(lds.change({"operation": "unmount"})["state"], "unmounted")
            self.assertEqual(cmd.call_args_list[1].args[0], "/usr/bin/systemd-run")
            self.assertIn("--uid=lightnas", cmd.call_args_list[1].args)
            self.assertEqual(cmd.call_args_list[1].args[-3:], ("/usr/bin/fusermount3", "-u", lds.TARGET))
            self.assertEqual(cmd.call_args_list[2].args, ("/usr/bin/systemctl", "stop", lds.UNIT))

    def test_busy_and_unexpected_filesystems_are_not_forcibly_detached(self):
        with patch.object(lds, "status", return_value={"state":"mounted"}), \
                patch.object(lds, "command", side_effect=subprocess.CalledProcessError(1, "fusermount3")) as cmd:
            with self.assertRaisesRegex(RuntimeError, "Close open files"):
                lds.change({"operation": "unmount"})
            cmd.assert_called_once()
            self.assertNotIn("-z", cmd.call_args.args)
        with patch.object(lds, "status", return_value={"state":"occupied"}), patch.object(lds, "command") as cmd:
            with self.assertRaisesRegex(RuntimeError, "unexpected"):
                lds.change({"operation": "unmount"})
            cmd.assert_not_called()

    def test_start_uses_a_one_shot_binding_and_waits_for_actual_mount(self):
        with tempfile.TemporaryDirectory() as path:
            req = Path(path) / "expected.env"
            def command(*args):
                if args[1] == "start":
                    self.assertEqual(req.read_text(), "LIGHTNAS_LDS_EXPECTED_BINDING=" + "a"*64 + "\n")
                    self.assertEqual(req.stat().st_mode & 0o777, 0o600)
                return "loaded"
            with patch.object(lds, "REQUEST", req), patch.object(lds, "readiness_issue", return_value=None), \
                    patch.object(lds, "mounted", side_effect=["unmounted","mounted","mounted"]), \
                    patch.object(lds, "command", side_effect=command):
                self.assertEqual(lds.change({"operation":"mount","binding":"a"*64})["state"], "mounted")
            self.assertFalse(req.exists())


    def test_unavailable_prerequisite_is_reported_before_starting(self):
        with patch.object(lds, "mounted", return_value="unmounted"), \
                patch.object(lds, "readiness_issue", return_value="mount-directory-not-empty") as readiness, \
                patch.object(lds, "command", return_value="loaded") as cmd:
            with self.assertRaisesRegex(RuntimeError, "directory is not empty"):
                lds.change({"operation":"mount", "binding":"b"*64})
            readiness.assert_called_once_with(check_target=True)
            cmd.assert_called_once_with("/usr/bin/systemctl", "show", "--property=LoadState", "--value", lds.UNIT)

    def test_do_not_probe_inside_an_existing_fuse_mount(self):
        with patch.object(lds, "mounted", return_value="mounted"), \
                patch.object(lds, "readiness_issue", return_value=None) as readiness, \
                patch.object(lds, "command", return_value="loaded"):
            self.assertEqual(lds.status()["state"], "mounted")
        readiness.assert_called_once_with(check_target=False)

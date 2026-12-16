import importlib.util
import pathlib
import plistlib
import subprocess
import unittest

spec = importlib.util.spec_from_file_location("desktop_dmg_detach",
    pathlib.Path(__file__).resolve().parents[1] / "test-support" / "desktop-dmg-detach.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
IMAGE = "/test/LightNAS Desktop.dmg"
VOLUME = "/test/private-volume"


def attached(device="/dev/disk2", *, image=IMAGE, mountpoint=VOLUME):
    return {"images":[{"image-path":image,"system-entities":[{"dev-entry":device},
        {"dev-entry":"/dev/disk3s1","mount-point":mountpoint}]}]}


class DetachTests(unittest.TestCase):
    def simulate(self, inventories, codes):
        calls = []
        pauses = []
        states = iter(inventories)
        outcomes = iter(codes)
        def command(args, timeout):
            calls.append(args)
            if args[0] == "info":
                return subprocess.CompletedProcess(args, 0, stdout=plistlib.dumps(next(states)))
            code = next(outcomes)
            return subprocess.CompletedProcess(args, code, stderr=b"Resource busy" if code else b"")
        return command, pauses.append, calls, pauses

    def test_retries_busy_apfs_image_by_original_device(self):
        command, pause, calls, pauses = self.simulate([attached(), attached(), {"images":[]}], [16, 0])
        helper.detach(IMAGE, VOLUME, command, pause)
        self.assertEqual([a for a in calls if a[0]=="detach"], [["detach","/dev/disk2"]]*2)
        self.assertEqual(pauses, [1])

    def test_absence_after_no_such_file_requires_no_retry(self):
        command, pause, calls, _ = self.simulate([attached(), {"images":[]}], [16])
        helper.detach(IMAGE, VOLUME, command, pause)
        self.assertEqual(calls.count(["detach","/dev/disk2"]), 1)

    def test_refuses_replaced_or_foreign_attachment(self):
        command, pause, calls, _ = self.simulate([attached(), attached("/dev/disk4")], [16])
        with self.assertRaisesRegex(RuntimeError, "attachment changed"):
            helper.detach(IMAGE, VOLUME, command, pause)
        self.assertNotIn(["detach","/dev/disk4"], calls)
        command, pause, calls, _ = self.simulate([attached(image="/test/foreign.dmg")], [])
        with self.assertRaisesRegex(ValueError, "another image"):
            helper.detach(IMAGE, VOLUME, command, pause)
        self.assertEqual(calls,[["info","-plist"]])

    def test_fails_after_bounded_retries_without_force(self):
        command, pause, calls, pauses = self.simulate([attached()]*5, [16]*4)
        with self.assertRaisesRegex(RuntimeError,"still attached"):
            helper.detach(IMAGE, VOLUME, command, pause)
        self.assertEqual(calls.count(["detach","/dev/disk2"]), 4)
        self.assertEqual(pauses, [1,2,3])

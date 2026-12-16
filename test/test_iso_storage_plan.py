import importlib.util
from pathlib import Path
import json
from tempfile import TemporaryDirectory
import unittest

spec = importlib.util.spec_from_file_location(
    "install_storage_plan", Path(__file__).resolve().parents[1] / "scripts/lightnas-install-storage-plan.py")
planner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(planner)
GIB = 1024**3


def drive(letter, gib=10, **overrides):
    return {"type": "disk", "path": "/dev/vd" + letter, "serial": "serial-" + letter,
            "size": gib * GIB, "read_only": False, "removable": False, "system": False,
            "partitions": [], "mounts": [], "holders": [], "signatures": [], **overrides}


class StorageSetupPlan(unittest.TestCase):
    def test_excludes_boot_data_missing_evidence_and_ambiguous_ids(self):
        inventory = [drive('a'), drive('b'), drive('c', partitions=['c1']),
                     drive('d', signatures=['zfs_member']), drive('e', mounts=None),
                     drive('f', serial='shared'), drive('g', serial='shared'),
                     drive('h', holders=['crypt']), drive('i', removable=True)]
        self.assertEqual([d['path'] for d in planner.eligible_data_drives(inventory, '/dev/vda')], ['/dev/vdb'])
        self.assertEqual(planner.eligible_data_drives(inventory, '/dev/vdz'), [])
        for selected in [['/dev/vda'], ['/dev/vdb', '/dev/vdb'], ['/dev/vdd']]:
            with self.assertRaises(ValueError):
                planner.plan_pool(inventory, '/dev/vda', selected)

    def test_one_drive_is_explicitly_unprotected_and_not_a_multidisk_operation(self):
        plan = planner.plan_pool([drive('a'), drive('b')], '/dev/vda', ['/dev/vdb'])
        self.assertEqual((plan['profile'], plan['action']), ('single', 'filesystem.create'))
        self.assertIn('No disk-failure', plan['protection'])

    def test_recommends_mirror_and_reports_unequal_sizes_conservatively(self):
        inv = [drive('a'), drive('b', 10), drive('c', 6)]
        paths = ['/dev/vdb', '/dev/vdc']
        mirror = planner.plan_pool(inv, '/dev/vda', paths)
        stripe = planner.plan_pool(inv, '/dev/vda', paths, 'raid0')
        self.assertEqual((mirror['profile'], mirror['capacity_estimate_bytes']), ('raid1', 6 * GIB))
        self.assertEqual((stripe['profile'], stripe['capacity_estimate_bytes']), ('raid0', 12 * GIB))
        self.assertEqual(mirror['drives'][0]['serial'], 'serial-b')

    def test_raid10_requires_even_drive_count_at_least_four(self):
        inv = [drive(letter) for letter in 'abcde']
        paths = [d['path'] for d in inv[1:]]
        for invalid in (paths[:2], paths[:3]):
            with self.assertRaisesRegex(ValueError, 'not available'):
                planner.plan_pool(inv, '/dev/vda', invalid, 'raid10')
        self.assertEqual(planner.plan_pool(inv, '/dev/vda', paths, 'raid10')['capacity_estimate_bytes'], 20 * GIB)

    def test_live_probe_uses_only_read_only_commands_and_fails_closed(self):
        def observed(letter, **overrides):
            return dict(type='disk', path='/dev/vd'+letter, kname='vd'+letter,
                        size=10*GIB, ro=False, rm=False, serial=letter, mountpoints=[None], **overrides)
        calls=[]
        def run(*argv):
            calls.append(argv)
            if argv[0]=='lsblk':
                return json.dumps({'blockdevices':[observed('a'),
                    observed('b'), observed('c', children=[{'type':'part'}]),
                    observed('d')]})
            assert argv[:3]==('wipefs','--no-act','--json')
            return json.dumps({'signatures':[{'type':'zfs_member'}] if argv[-1].endswith('d') else []})
        with TemporaryDirectory() as root:
            for kname in ['vda','vdb','vdc','vdd']:
                (Path(root)/kname/'holders').mkdir(parents=True)
            inventory=planner.probe_data_inventory(run=run,sys_class=root)
            self.assertEqual([d['path'] for d in planner.eligible_data_drives(inventory,'/dev/vda')],['/dev/vdb'])
            self.assertFalse(any(cmd[-1]=='/dev/vdc' for cmd in calls[1:]))

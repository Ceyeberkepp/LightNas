import runpy
from pathlib import Path
import unittest
import tempfile
from unittest.mock import Mock, patch
from PIL import Image

RUN = runpy.run_path(str(Path(__file__).with_name('iso-qemu-gui-dwell.py')))

class KeyboardFixtureInstallTest(unittest.TestCase):
    def test_requires_exact_target_and_unique_affirmative(self):
        decide = RUN['keyboard_fixture_erase_ready']
        frame = Image.new('RGB',(200,100),(168,168,168))
        frame.paste((168,0,0),(20,50,40,65))
        lines = [[(x,0,y,190,y+10)] for y,x in enumerate(['PERMANENTLY ERASE ALL DATA','/dev/vda','install LightNAS'])]
        lines += [[('Yes',20,50,40,65),('No',60,50,80,65)]]
        self.assertTrue(decide(lines,frame))
        self.assertFalse(decide(lines[:1]+[[('/dev/vdb',0,1,190,11)]]+lines[2:],frame))
        frame.paste((168,0,0),(60,50,80,65))
        self.assertFalse(decide(lines,frame))
        frame.paste((168,168,168),(20,50,40,65))
        self.assertFalse(decide(lines,frame))

    def test_main_dispatches_keyboard_without_graphical_fallback(self):
        main = RUN['main']
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'fixture.iso'
            source.write_bytes(b'fixture')
            digest = RUN['digest_of'](source)
            keyboard, reboot = Mock(), Mock()
            forbidden = Mock(side_effect=AssertionError('graphical fallthrough'))
            def fake_create(command, **options):
                Path(command[-2]).write_bytes(b'blank')
            def fake_install(qemu, iso, work, evidence, **options):
                self.assertEqual(options, {'install_fixture': True})
                (work / 'BLANK-GUI-ONLY.qcow2').write_bytes(b'installed')
            keyboard.side_effect = fake_install
            with patch('sys.argv', ['runner', str(source), digest, str(Path(folder)/'evidence'), '--keyboard-install-fixture']), \
                 patch('subprocess.run', side_effect=fake_create), \
                 patch.dict(main.__globals__, {'keyboard_boot_preview':keyboard, 'gui_install':forbidden, 'disk_only':reboot}):
                main()
            keyboard.assert_called_once()
            reboot.assert_called_once()
            forbidden.assert_not_called()

import runpy
from pathlib import Path
import unittest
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

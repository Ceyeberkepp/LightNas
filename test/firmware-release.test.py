import hashlib
import importlib.util
import tempfile
import unittest
import zipfile
from pathlib import Path
spec = importlib.util.spec_from_file_location("fetch_ovmf", Path(__file__).resolve().parents[1] / "scripts/firmware/fetch-ovmf.py")
fw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fw)

class FirmwareReleaseTest(unittest.TestCase):
    def test_exact_release_asset(self):
        release = {"tag_name": fw.TAG, "draft": False, "prerelease": False, "assets": [{
            "name": fw.ASSET, "state": "uploaded", "size": 100,
            "browser_download_url": f"https://github.com/Ceyeberkepp/LightNas/releases/download/{fw.TAG}/{fw.ASSET}",
            "digest": "sha256:" + "a" * 64}]}
        self.assertEqual(fw.release_digest(release), "a" * 64)
        release["assets"][0]["digest"] = None
        with self.assertRaises(ValueError):
            fw.release_digest(release)

    def test_extract_rejects_unexpected_and_bad_digest(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "firmware.zip"
            out = root / "out"
            out.mkdir()
            with zipfile.ZipFile(archive, "w") as z:
                for name in fw.FILES:
                    z.writestr(name, b"test")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with self.assertRaises(ValueError):
                fw.extract(archive, out, "c" * 64)
            fw.extract(archive, out, digest)
            self.assertEqual(set(p.name for p in out.iterdir()), fw.FILES)
            with zipfile.ZipFile(archive, "a") as z:
                z.writestr("../escape", b"no")
            with self.assertRaises(ValueError):
                fw.extract(archive, out, hashlib.sha256(archive.read_bytes()).hexdigest())

if __name__ == "__main__":
    unittest.main()

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

BUILDER=Path(__file__).resolve().parents[1]/'scripts/build-nas-source-release.py'

class BuildSourceReleaseTest(unittest.TestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root=Path(root.name)
        self.repo=self.root/'repo'
        self.repo.mkdir()
        self.git('init','-q')
        (self.repo/'src').mkdir()
        (self.repo/'public').mkdir()
        (self.repo/'src/server.mjs').write_text('// verified committed source')
        (self.repo/'public/index.html').write_text('<title>LightNAS fixture</title>')
        (self.repo/'package.json').write_text(json.dumps({'name':'lightweight-ai-nas-os','version':'1.2.3'}))
        self.git('add','.')
        self.git('-c','user.email=fixture@example.invalid','-c','user.name=Fixture','commit','-qm','Fixture')
        self.commit=self.git('rev-parse','HEAD').strip()

    def git(self,*args):
        return subprocess.check_output(['git','-C',str(self.repo),*args],text=True)

    def build(self,name,commit=None,version='1.2.3'):
        return subprocess.run([sys.executable,str(BUILDER),str(self.repo),commit or self.commit,version,str(self.root/name)],
                              capture_output=True,text=True,timeout=15)

    def test_build_reads_immutable_commit_and_builds_the_same_bytes_twice(self):
        (self.repo/'src/server.mjs').write_text('// unsaved local edit')
        (self.repo/'local-only-test.txt').write_text('not part of this package')
        one=self.build('one.tar.gz')
        two=self.build('two.tar.gz')
        self.assertEqual(one.returncode,0,one.stderr)
        self.assertEqual(two.returncode,0,two.stderr)
        path=self.root/'one.tar.gz'
        metadata=json.loads(one.stdout)
        self.assertEqual(metadata,json.loads(two.stdout))
        self.assertEqual(metadata['sha256'],hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(path.read_bytes(),(self.root/'two.tar.gz').read_bytes())
        with tarfile.open(path,'r:gz') as archive:
            self.assertEqual(archive.extractfile('lightnas-source/src/server.mjs').read(),b'// verified committed source')
            self.assertNotIn('lightnas-source/local-only-test.txt',archive.getnames())

    def test_version_mismatch_and_unpinned_references_publish_nothing(self):
        mismatch=self.build('mismatch.tar.gz',version='1.2.4')
        symbolic=self.build('symbolic.tar.gz',commit='HEAD')
        self.assertNotEqual(mismatch.returncode,0)
        self.assertIn('does not match',mismatch.stderr)
        self.assertNotEqual(symbolic.returncode,0)
        self.assertIn('exact commit',symbolic.stderr)
        self.assertFalse(list(self.root.glob('*.tar.gz')))

    def test_existing_artifact_is_never_replaced(self):
        previous=self.root/'release.tar.gz'
        previous.write_bytes(b'older staged artifact')
        self.assertNotEqual(self.build(previous.name).returncode,0)
        self.assertEqual(previous.read_bytes(),b'older staged artifact')

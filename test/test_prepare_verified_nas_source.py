import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('prepare_source',Path(__file__).resolve().parents[1]/'scripts/prepare-verified-nas-source.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

class PreparedSourceTest(unittest.TestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root=Path(root.name)
        self.out=self.root/'tree'
        self.out.mkdir(mode=0o700)
        self.archive=self.root/'release.tar.gz'

    def make_archive(self, *, extras=(), skip=()):
        with tarfile.open(self.archive,'w:gz') as bundle:
            root=tarfile.TarInfo('release')
            root.type=tarfile.DIRTYPE
            bundle.addfile(root)
            layout={'package.json':json.dumps({'name':'lightweight-ai-nas-os','version':'1.0.1'}),
                    'src/server.mjs':'// test fixture',
                    'public/index.html':'<title>Fixture</title>'}
            for name,text in layout.items():
                if name in skip:
                    continue
                content=text.encode()
                info=tarfile.TarInfo('release/'+name)
                info.size=len(content)
                info.mode=0o6755 if name.endswith('.mjs') else 0o644
                bundle.addfile(info,io.BytesIO(content))
            for item in extras:
                bundle.addfile(item,io.BytesIO())
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def test_valid_source_and_private_modes(self):
        source.prepare(self.archive,self.out,self.make_archive(),'1.0.1')
        app=self.out/'src/server.mjs'
        self.assertEqual(app.read_text(),'// test fixture')
        self.assertEqual(app.stat().st_mode&0o7777,0o700)
        self.assertEqual((self.out/'package.json').stat().st_mode&0o7777,0o600)

    def test_archive_must_have_required_nas_files(self):
        with self.assertRaisesRegex(ValueError,'required NAS source file'):
            source.prepare(self.archive,self.out,self.make_archive(skip=('public/index.html',)),'1.0.1')

    def test_changed_digest_leaves_empty_destination(self):
        self.make_archive()
        with self.assertRaisesRegex(ValueError,'digest changed'):
            source.prepare(self.archive,self.out,'0'*64,'1.0.1')
        self.assertFalse(any(self.out.iterdir()))

    def test_non_source_entry_is_refused(self):
        entry=tarfile.TarInfo('release/linked.sample')
        entry.type=tarfile.SYMTYPE
        entry.linkname='src/server.mjs'
        with self.assertRaisesRegex(ValueError,'only directories and regular files'):
            source.prepare(self.archive,self.out,self.make_archive(extras=(entry,)),'1.0.1')

    def test_uncompressed_limit_applies_while_parsing(self):
        digest=self.make_archive()
        with patch.object(source,'MAX_EXPANDED_BYTES',512):
            with self.assertRaisesRegex(ValueError,'Expanded source archive'):
                source.prepare(self.archive,self.out,digest,'1.0.1')

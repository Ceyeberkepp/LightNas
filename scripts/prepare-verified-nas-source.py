"""Prepare an already verified release archive in a private empty directory.

No install, network, dependency setup or processing of configuration outside
that directory. The caller verifies the signed release envelope first.
"""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
import unicodedata

MAX_EXPANDED_BYTES = 256 * 1024 * 1024
MAX_MEMBERS = 20_000
MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
REQUIRED = ('package.json', 'src/server.mjs', 'public/index.html')


class ExpandedBudget:
    def __init__(self, stream):
        self.stream = stream
        self.remaining = MAX_EXPANDED_BYTES

    def read(self, count):
        data = self.stream.read(min(count, self.remaining + 1))
        self.remaining -= len(data)
        if self.remaining < 0:
            raise ValueError('Expanded source archive exceeds its limit')
        return data


def fingerprint(st):
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def entry_parts(name):
    if not isinstance(name, str) or len(name) > 4096 or '\\' in name:
        raise ValueError('Invalid source archive path')
    parts = name.rstrip('/').split('/')
    if len(parts) > 64 or any(
        p in ('', '.', '..', '.git', 'node_modules') or len(os.fsencode(p)) > 255
        or any(ord(c) < 32 or ord(c) == 127 for c in p)
        for p in parts
    ):
        raise ValueError('Invalid source archive path')
    return parts


def prepare(archive, destination, digest, version, expected_source_commit=None):
    if not re.fullmatch(r'[a-f0-9]{64}', digest) or not re.fullmatch(r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)', version):
        raise ValueError('Expected signed package coordinates')
    if expected_source_commit is not None and (not isinstance(expected_source_commit,str)
            or not re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})',expected_source_commit)):
        raise ValueError('Expected exact signed source commit')
    out = Path(destination)
    if out.resolve(strict=True) != out or not out.is_dir():
        raise ValueError('Expected a real private release directory')
    info = out.stat()
    if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700 or any(out.iterdir()):
        raise ValueError('Expected an empty private release directory')
    fd = os.open(archive, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= MAX_ARCHIVE_BYTES:
            raise ValueError('Expected a bounded regular release archive')
        hash_state = hashlib.sha256()
        count = 0
        while block := source.read(256 * 1024):
            count += len(block)
            if count > before.st_size:
                raise ValueError('Release archive changed during verification')
            hash_state.update(block)
        if count != before.st_size or hash_state.hexdigest() != digest:
            raise ValueError('Release archive digest changed before extraction')
        source.seek(0)
        top = None
        seen = set()
        prefixes = {}
        with gzip.GzipFile(fileobj=source) as gzip_stream:
            bounded = ExpandedBudget(gzip_stream)
            with tarfile.open(fileobj=bounded, mode='r|') as bundle:
                if expected_source_commit is not None and bundle.pax_headers.get('comment')!=expected_source_commit:
                    raise ValueError('Source archive Git commit does not match signed provenance')
                for index, item in enumerate(bundle, 1):
                    if expected_source_commit is not None and (bundle.pax_headers.get('comment')!=expected_source_commit
                            or item.pax_headers.get('comment')!=expected_source_commit):
                        raise ValueError('Source archive Git commit changed within archive')
                    if index > MAX_MEMBERS:
                        raise ValueError('Too many release archive entries')
                    parts = entry_parts(item.name)
                    if top is None:
                        if len(parts) != 1 or not item.isdir():
                            raise ValueError('Expected one explicit release root directory')
                        top = parts[0]
                    if parts[0] != top or any(k.startswith('GNU.sparse') for k in item.pax_headers):
                        raise ValueError('Unexpected release tree format')
                    components = tuple(parts[1:])
                    if components in seen:
                        raise ValueError('Duplicate release entry')
                    seen.add(components)
                    if not (item.isdir() or item.isfile()):
                        raise ValueError('Release archives may contain only directories and regular files')
                    for length in range(1, len(components) + 1):
                        spelling = components[:length]
                        key = tuple(unicodedata.normalize('NFC', value).casefold() for value in spelling)
                        if prefixes.setdefault(key, spelling) != spelling:
                            raise ValueError('Conflicting release path spellings')
                    target = out.joinpath(*components)
                    if item.isdir():
                        target.mkdir(parents=True, exist_ok=True, mode=0o700)
                    else:
                        if not components or not 0 <= item.size <= MAX_EXPANDED_BYTES:
                            raise ValueError('Invalid regular release entry size')
                        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                        with bundle.extractfile(item) as content, target.open('xb') as output:
                            remaining = item.size
                            while remaining:
                                block = content.read(min(remaining,256 * 1024))
                                if not block:
                                    raise ValueError('Truncated release entry')
                                output.write(block)
                                remaining -= len(block)
                        target.chmod(0o700 if item.mode & 0o111 else 0o600)
            # Continue through gzip EOF to enforce the expanded cap and CRC.
            while bounded.read(256 * 1024):
                pass
        if fingerprint(before) != fingerprint(os.fstat(source.fileno())):
            raise ValueError('Release archive changed during extraction')
    for entry in REQUIRED:
        if not (out / entry).is_file() or (out / entry).stat().st_size == 0:
            raise ValueError('The package is missing a required NAS source file')
    metadata_file = out / 'package.json'
    if metadata_file.stat().st_size > 65536:
        raise ValueError('The package metadata exceeds its size limit')
    metadata = json.loads(metadata_file.read_text(encoding='utf-8'))
    if not isinstance(metadata, dict) or metadata.get('name') != 'lightweight-ai-nas-os' or metadata.get('version') != version:
        raise ValueError('The source product or version does not match its signed manifest')


if __name__ == '__main__':
    os.umask(0o077)
    if len(sys.argv) not in (5,6):
        sys.exit('usage: prepare-verified-nas-source.py ARCHIVE EMPTY_PRIVATE_DIR SHA256 VERSION [SOURCE_COMMIT]')
    try:
        prepare(*sys.argv[1:])
    except (OSError, KeyError, ValueError, tarfile.TarError, EOFError) as error:
        sys.exit(str(error))

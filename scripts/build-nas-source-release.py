"""Build an unsigned LightNAS package from one pinned local Git commit."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

MAX_BYTES = 256 * 1024 * 1024
GIT_ENV = {
    'PATH':os.environ.get('PATH', os.defpath),
    'LC_ALL':'C',
    'HOME':'/nonexistent',
    'GIT_CONFIG_NOSYSTEM':'1',
    'GIT_CONFIG_GLOBAL':'/dev/null',
    'GIT_NO_LAZY_FETCH':'1',
    'GIT_NO_REPLACE_OBJECTS':'1',
    'GIT_TERMINAL_PROMPT':'0',
}

def git(repo, *args):
    return ['git','-C',str(repo),*args]

def capture(repo, *args):
    return subprocess.check_output(git(repo,*args),env=GIT_ENV,stderr=subprocess.PIPE,timeout=10)

def sync_directory(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def build(repo, commit, version, output):
    repo=Path(repo).resolve(strict=True)
    output=Path(output)
    target=output.parent.resolve(strict=True)/output.name
    if not target.name.endswith('.tar.gz') or os.path.lexists(target):
        raise ValueError('Choose a new .tar.gz output path')
    if not re.fullmatch(r'[a-f0-9]{40}',commit) or not re.fullmatch(r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)',version) or any(int(n)>9007199254740991 for n in version.split('.')):
        raise ValueError('Pin an exact commit object, not a branch or tag')
    if capture(repo,'cat-file','-t',commit).strip()!=b'commit':
        raise ValueError('The pinned object is not a commit')
    package=commit+':package.json'
    if int(capture(repo,'cat-file','-s',package))>65536:
        raise ValueError('Commit package metadata exceeds its size limit')
    metadata=json.loads(capture(repo,'cat-file','blob',package))
    if not isinstance(metadata,dict) or metadata.get('name')!='lightweight-ai-nas-os' or metadata.get('version')!=version:
        raise ValueError('Commit package product/version does not match the requested release')

    lockfile=commit+':package-lock.json'
    if int(capture(repo,'cat-file','-s',lockfile))>1024*1024:
        raise ValueError('Commit lockfile metadata exceeds its size limit')
    lock=json.loads(capture(repo,'cat-file','blob',lockfile))
    if not isinstance(lock,dict) or lock.get('version')!=version or lock.get('packages',{}).get('',{}).get('version')!=version:
        raise ValueError('Commit lockfile version does not match the requested release')

    with tempfile.TemporaryDirectory(prefix='.lightnas-source-build-',dir=target.parent) as temp:
        work=Path(temp)
        archive=work/'release.tar.gz'
        with archive.open('xb') as output_file, gzip.GzipFile(filename='',fileobj=output_file,mode='wb',mtime=0) as compressed:
            with subprocess.Popen(git(repo,'archive','--format=tar','--prefix=lightnas-source/',commit),
                                  env=GIT_ENV, stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as process:
                try:
                    total=0
                    while chunk:=process.stdout.read(256*1024):
                        total+=len(chunk)
                        if total>MAX_BYTES:
                            raise ValueError('Source package exceeds the release size limit')
                        compressed.write(chunk)
                    if process.wait(timeout=10)!=0:
                        raise ValueError('Git did not produce a complete source archive')
                except BaseException:
                    process.kill()
                    process.wait()
                    raise
        with archive.open('rb') as ready:
            digest=hashlib.file_digest(ready,'sha256').hexdigest()
            os.fsync(ready.fileno())
        prepared=work/'verify'
        prepared.mkdir(mode=0o700)
        validator=Path(__file__).with_name('prepare-verified-nas-source.py')
        subprocess.run([sys.executable,str(validator),str(archive),str(prepared),digest,version,commit],
                       check=True,timeout=30)
        size=archive.stat().st_size
        if not 0 < size <= MAX_BYTES:
            raise ValueError('Compressed package exceeds the release size limit')
        # Do not replace a previously staged archive, including one created by
        # a concurrent builder between preflight and publication.
        os.link(archive,target)
        sync_directory(target.parent)
    return {'commit':commit,'version':version,'sha256':digest,'bytes':size}

if __name__=='__main__':
    os.umask(0o077)
    if len(sys.argv)!=5:
        sys.exit('usage: build-nas-source-release.py LOCAL_REPO FULL_COMMIT_SHA VERSION NEW_PACKAGE.tar.gz')
    try:
        print(json.dumps(build(*sys.argv[1:])))
    except (OSError,ValueError,subprocess.SubprocessError) as error:
        sys.exit(str(error))

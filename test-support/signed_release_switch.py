"""Disposable release switch prototype. Not installed and never uses appliance directories.

The caller supplies already-staged immutable app slots and a health check.
This fixture only moves the app selection; native dependencies and runtime
data compatibility are separate gates.
"""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat
import uuid


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class ReleaseSwitch:
    SLOT = {'slots/blue', 'slots/green'}

    def __init__(self, root, verify_running_release):
        self.root = Path(root).resolve(strict=True)
        rst = self.root.stat()
        if rst.st_uid != os.geteuid() or stat.S_IMODE(rst.st_mode) != 0o700:
            raise ValueError('Expected a private mode-0700 fixture root')
        self.active = self.root / 'active'
        self.pending = self.root / 'pending.json'
        self.verify = verify_running_release

    @contextmanager
    def _locked(self):
        fd = os.open(self.root / '.update.lock',
                     os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError('Invalid update lock')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise RuntimeError('A release switch is already running') from error
            yield
        finally:
            os.close(fd)

    def _slot(self, value):
        if not isinstance(value, str) or value not in self.SLOT:
            raise ValueError('Expected a managed fixture release slot')
        path = self.root / value
        if path.resolve(strict=True) != path or not path.is_dir():
            raise ValueError('Fixture slot must be a real local directory')
        return path

    def _current(self):
        selection = os.readlink(self.active)
        self._slot(selection)
        return selection

    def _select(self, name):
        self._slot(name)
        next_link = self.root / ('.active-' + uuid.uuid4().hex)
        next_link.symlink_to(name)
        try:
            os.replace(next_link, self.active)
            sync_dir(self.root)
        finally:
            next_link.unlink(missing_ok=True)

    def _record(self, previous, candidate):
        stage = self.root / ('.pending-' + uuid.uuid4().hex)
        try:
            fd = os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as file:
                json.dump({'version': 1, 'previous': previous, 'candidate': candidate}, file)
                file.flush()
                os.fsync(file.fileno())
            os.replace(stage, self.pending)
            sync_dir(self.root)
        finally:
            stage.unlink(missing_ok=True)

    def _read_record(self):
        try:
            fd = os.open(self.pending, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return None
        with os.fdopen(fd, 'rb') as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                raise ValueError('Invalid pending update record')
            raw = file.read(1025)
        if len(raw) > 1024:
            raise ValueError('Invalid pending update record length')
        entry = json.loads(raw)
        if (not isinstance(entry, dict) or set(entry) != {'version','previous','candidate'} or
                type(entry['version']) is not int or entry['version'] != 1 or entry['previous'] == entry['candidate']):
            raise ValueError('Invalid pending update record')
        self._slot(entry['previous'])
        self._slot(entry['candidate'])
        return entry

    def _clear(self):
        self.pending.unlink()
        sync_dir(self.root)

    def _recover(self, entry):
        previous = entry['previous']
        # Select the known prior build even if the interrupted writer had
        # recorded the trial but not yet switched the active link.
        self._select(previous)
        self.verify(self._slot(previous))
        self._clear()
        return previous

    def recover_if_pending(self):
        with self._locked():
            entry = self._read_record()
            return self._recover(entry) if entry else None

    def try_candidate(self, candidate):
        with self._locked():
            if self._read_record() is not None:
                raise RuntimeError('Recover the interrupted update before another trial')
            previous = self._current()
            candidate_path = self._slot(candidate)
            if previous == candidate:
                raise ValueError('Expected the inactive candidate slot')
            # Persist the rollback instruction before changing the selector.
            self._record(previous, candidate)
            self._select(candidate)
            try:
                self.verify(candidate_path)
            except Exception:
                self._recover({'previous': previous, 'candidate': candidate})
                raise
            # Removal of the durably recorded journal is the commit point.
            self._clear()
            return candidate

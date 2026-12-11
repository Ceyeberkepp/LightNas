"""Fixed, local-only systemd operation for the experimental LDS mount."""
import os
import stat
import re
import tempfile
import subprocess
import threading
import time
from pathlib import Path

UNIT = "lightnas-lds-live.service"
TARGET = "/mnt/lightnas-lds-live/mount"
CLIENT = "/usr/local/bin/lds-mount"
REQUEST = Path("/run/lightnas-lds-live-request.env")
LOCK = threading.Lock()


def mounted():
    for row in Path("/proc/1/mountinfo").read_text().splitlines():
        local, sep, remote = row.partition(" - ")
        left, right = local.split(), remote.split()
        if not sep or len(left) < 6 or left[4] != TARGET:
            continue
        if len(right) >= 2 and (right[0] == "fuse" or right[0].startswith("fuse.")) and right[1] == "lds-live":
            return "mounted" if "rw" in left[5].split(",") else "occupied"
        return "occupied"
    return "unmounted"


def ready():
    try:
        client = os.lstat(CLIENT)
        return (stat.S_ISREG(client.st_mode) and client.st_uid == 0 and not client.st_mode & 0o022
                and os.access(CLIENT, os.X_OK) and stat.S_ISCHR(os.stat("/dev/fuse").st_mode))
    except OSError:
        return False


def command(*args, timeout=15):
    return subprocess.run(args, timeout=timeout, capture_output=True, check=True, text=True).stdout.strip()


def status():
    state = mounted()
    try:
        installed = command("/usr/bin/systemctl", "show", "--property=LoadState", "--value", UNIT) == "loaded"
    except (subprocess.SubprocessError, OSError):
        installed = False
    return {"state": state, "available": installed and ready(), "mountPoint": TARGET}


def change(data):
    if not isinstance(data, dict):
        raise ValueError("exact LDS mount operation required")
    operation = data.get("operation")
    binding = data.get("binding")
    if operation == "mount":
        if set(data) != {"operation", "binding"} or not isinstance(binding, str) or not re.fullmatch("[0-9a-f]{64}", binding):
            raise ValueError("exact LDS namespace binding required")
    elif operation != "unmount" or set(data) != {"operation"}:
        raise ValueError("exact LDS mount operation required")
    with LOCK:
        current = status()
        if current["state"] == "occupied":
            raise RuntimeError("LDS will not replace or unmount an unexpected filesystem.")
        if operation == "mount":
            if current["state"] == "mounted":
                return current
            if not current["available"]:
                raise RuntimeError("Install the native LDS client and expose /dev/fuse before mounting.")
            # systemd reads this root-owned file before running the unit.
            fd, temp = tempfile.mkstemp(prefix=".lightnas-lds-request.", dir=REQUEST.parent)
            try:
                with os.fdopen(fd, "w") as f:
                    f.write("LIGHTNAS_LDS_EXPECTED_BINDING=" + binding + "\n")
                os.replace(temp, REQUEST)
                command("/usr/bin/systemctl", "start", UNIT)
            finally:
                Path(temp).unlink(missing_ok=True)
                REQUEST.unlink(missing_ok=True)
            for _ in range(60):
                if mounted() == "mounted":
                    return status()
                time.sleep(0.2)
            # Never force a detach or stop a visible mount.
            if mounted() == "unmounted":
                command("/usr/bin/systemctl", "stop", UNIT)
            raise RuntimeError("LDS mount did not appear. Check the LDS service journal.")
        if current["state"] == "mounted":
            try:
                # The host agent uses PrivateTmp and has a separate mount namespace.
                # PID 1 starts a fixed helper in the same namespace as the mount.
                command("/usr/bin/systemd-run", "--quiet", "--wait", "--collect",
                        "--unit=lightnas-lds-live-unmount", "--uid=lightnas", "--gid=lightnas",
                        "--property=TimeoutStartSec=10s", "--", "/usr/bin/fusermount3", "-u", TARGET)
            except subprocess.SubprocessError as exc:
                raise RuntimeError("LDS remains mounted. Close open files and retry unmounting.") from exc
            if mounted() != "unmounted":
                raise RuntimeError("Could not verify the LDS unmount; the service was left running.")
            command("/usr/bin/systemctl", "stop", UNIT)
        return status()

#!/usr/bin/env python3
"""Report local hardware evidence without starting LightNAS or altering the host."""
import argparse
import errno
import fcntl
import json
import os
import platform
import re
import signal
import stat
import subprocess
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

NODE_ARCH = {"amd64": "x64", "i386": "ia32", "arm64": "arm64", "armhf": "arm",
             "armel": "arm", "riscv64": "riscv64"}
KVM_GET_API_VERSION = 0xAE00


def runtime(architecture, run=subprocess.run):
    # Execute the binary and compare its compiled architecture with the userland.
    try:
        proc = run(["node", "-p", "JSON.stringify({arch:process.arch,version:process.versions.node})"],
                   timeout=5, check=False, text=True, capture_output=True)
    except FileNotFoundError:
        return {"status": "not-installed"}
    except subprocess.TimeoutExpired:
        return {"status": "timed-out"}
    except OSError:
        return {"status": "cannot-execute"}
    if proc.returncode == -signal.SIGILL:
        return {"status": "illegal-instruction"}
    if proc.returncode:
        return {"status": "cannot-execute"}
    try:
        data = json.loads(proc.stdout)
        arch, version = data["arch"], data["version"]
        if not isinstance(arch, str) or not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        return {"status": "unrecognized-runtime"}
    if architecture not in NODE_ARCH or NODE_ARCH[architecture] != arch:
        status = "architecture-mismatch"
    elif int(version.split(".")[0]) < 22:
        status = "version-too-old"
    else:
        status = "execution-passed"
    return {"status": status, "architecture": arch, "version": version}


def device(path, check_kvm=False):
    fd = None
    try:
        if not stat.S_ISCHR(os.stat(path).st_mode):
            return "not-a-character-device"
        fd = os.open(path, os.O_RDWR | os.O_CLOEXEC)
        if check_kvm and fcntl.ioctl(fd, KVM_GET_API_VERSION, 0) != 12:
            return "unexpected-kvm-api"
        return "accessible"
    except OSError as exc:
        return {errno.ENOENT: "not-exposed", errno.EACCES: "access-denied",
                errno.EPERM: "access-denied"}.get(exc.errno, "unavailable")
    finally:
        if fd is not None:
            os.close(fd)


def collect():
    spec = spec_from_file_location("lightnas_platform_preflight", Path(__file__).with_name("platform-preflight.py"))
    preflight = module_from_spec(spec)
    spec.loader.exec_module(preflight)
    host = preflight.inspect()
    return {
        "architecture": host["architecture"],
        "kernelArchitecture": host["machine"],
        "kernelRelease": platform.release(),
        "ramMiB": host["ramMiB"],
        "cpuCount": host["cpuCount"],
        "x86CpuFlags": {flag: flag in host["cpuFlags"] for flag in ("lm","sse2","ssse3","sse4_2","avx","vmx","svm")}
                       if host["architecture"] in ("amd64","i386") else None,
        "node": runtime(host["architecture"]),
        "kvm": device("/dev/kvm", check_kvm=True),
        "fuse": device("/dev/fuse"),
        "qualification": "preflight-only"
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    print(json.dumps(collect(), indent=2, sort_keys=True))

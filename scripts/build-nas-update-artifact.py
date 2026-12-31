#!/usr/bin/env python3
"""Build the exact unsigned public-source NAS candidate for a manual release job.
The workflow supplies protected tag evidence; a local run is only a fixture.
This script never changes a Git ref, signs, installs or publishes a package.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

REPOSITORY = "ceyeberkepp/lightnas"
VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
GIT_ENV = {
    "PATH": os.environ.get("PATH", os.defpath), "LC_ALL": "C", "HOME": "/nonexistent",
    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_NO_LAZY_FETCH": "1", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_TERMINAL_PROMPT": "0",
}

def require(ok, note):
    if not ok:
        raise ValueError(note)

def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], env=GIT_ENV,
                                   stderr=subprocess.DEVNULL, timeout=15).decode("ascii").strip()

def build(repo, out):
    source = Path(repo).resolve(strict=True)
    output = Path(out).absolute()
    require(output.parent.resolve(strict=True) == output.parent and not os.path.lexists(output),
            "Artifact output must be a new directory in its real parent")
    tag = os.environ.get("GITHUB_REF_NAME", "")
    commit = os.environ.get("GITHUB_SHA", "")
    require(os.environ.get("GITHUB_REPOSITORY", "").lower() == REPOSITORY
            and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and os.environ.get("GITHUB_REF_TYPE") == "tag"
            and os.environ.get("GITHUB_REF_PROTECTED") == "true"
            and os.environ.get("GITHUB_RUN_ATTEMPT") == "1",
            "Require manual dispatch of a protected tag, first run attempt, on the official source repository")
    require(re.fullmatch("v" + VERSION, tag) and len(tag) <= 41 and re.fullmatch(r"[a-f0-9]{40}", commit),
            "Require exact version tag and full source commit")
    version = tag[1:]
    require(os.environ.get("GITHUB_REF") == "refs/tags/" + tag
            and git(source, "rev-parse", "HEAD") == commit
            and git(source, "rev-parse", "refs/tags/" + tag + "^{commit}") == commit,
            "Checked-out commit, dispatch commit and exact tag target must match")
    output.mkdir(mode=0o700)
    archive = output / f"lightnas-nas-{version}-source.tar.gz"
    try:
        receipt = subprocess.check_output([
            sys.executable, "-I", "-B", str(source / "scripts/build-nas-source-release.py"),
            str(source), commit, version, str(archive),
        ], env=GIT_ENV, timeout=120)
        observed = json.loads(receipt)
        require(set(observed) == {"commit", "version", "sha256", "bytes"} and observed["commit"] == commit
                and observed["version"] == version and re.fullmatch(r"[a-f0-9]{64}", observed["sha256"])
                and type(observed["bytes"]) is int and observed["bytes"] == archive.stat().st_size,
                "Unexpected builder receipt")
        with (output / "build-receipt.json").open("x", encoding="utf-8") as f:
            json.dump(observed, f, separators=(",", ":"))
            f.write("\n")
        require({p.name for p in output.iterdir()} == {archive.name, "build-receipt.json"}, "Unexpected artifact members")
        print(json.dumps(observed))
    except BaseException:
        shutil.rmtree(output)
        raise

if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) != 3:
        sys.exit("usage: build-nas-update-artifact.py REPO NEW_ARTIFACT_DIRECTORY")
    try:
        build(*sys.argv[1:])
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))

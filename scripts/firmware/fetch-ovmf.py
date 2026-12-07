#!/usr/bin/env python3
"""Validate release metadata and extract only the approved firmware file set."""
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

TAG = "firmware-ovmf-x64-202608"
ASSET = "lightnas-ovmf-x64-202608.zip"
FILES = {"OVMF_CODE.fd", "OVMF_VARS.fd", "Logo.bmp", "EDK2-LICENSE.txt",
         "EDK2-REVISION", "SHA256SUMS"}
MAX_BYTES = 16 * 1024 * 1024


def release_digest(release):
    if release.get("tag_name") != TAG or release.get("draft") or release.get("prerelease"):
        raise ValueError("Unexpected firmware release")
    assets = [a for a in release.get("assets", []) if a.get("name") == ASSET]
    if len(assets) != 1:
        raise ValueError("Expected exactly one firmware asset")
    asset = assets[0]
    expected_url = f"https://github.com/Ceyeberkepp/LightNas/releases/download/{TAG}/{ASSET}"
    digest = asset.get("digest") or ""
    if (asset.get("browser_download_url") != expected_url or asset.get("state") != "uploaded"
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest)
            or not 0 < asset.get("size", 0) <= MAX_BYTES):
        raise ValueError("Firmware asset metadata is incomplete or invalid")
    return digest.split(":", 1)[1]


def extract(archive, output, digest):
    archive = Path(archive)
    if archive.stat().st_size > MAX_BYTES or hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError("Firmware archive digest or size mismatch")
    with zipfile.ZipFile(archive) as zipped:
        entries = zipped.infolist()
        if (len(entries) != len(FILES) or {e.filename for e in entries} != FILES
                or sum(e.file_size for e in entries) > MAX_BYTES):
            raise ValueError("Unexpected firmware archive contents")
        for entry in entries:
            # Write ordinary files only, never trust archive permissions or links.
            (Path(output) / entry.filename).write_bytes(zipped.read(entry))


if __name__ == "__main__":
    if sys.argv[1] == "digest":
        print(release_digest(json.loads(Path(sys.argv[2]).read_text())))
    elif sys.argv[1] == "extract":
        extract(*sys.argv[2:])
    else:
        sys.exit("Invalid firmware validation operation")

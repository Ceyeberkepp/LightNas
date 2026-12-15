"""Windows archive I/O using Python stdlib, also usable on Linux builders."""
import os
from pathlib import Path
import sys
import zipfile


def pack(output, root):
    with zipfile.ZipFile(output, "x", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for item in sorted(root.rglob("*")):
            if item.is_symlink():
                raise ValueError("A Windows preview must not contain symlinks.")
            if item.is_file():
                archive.write(item, item.relative_to(root.parent).as_posix())


operation, first, second = sys.argv[1:]
if operation == "pack":
    pack(Path(first), Path(second))
elif operation == "unpack-pinned-runtime":
    # The caller verifies the immutable upstream SHA-256 before extraction.
    with zipfile.ZipFile(first) as source:
        source.extractall(second)
elif operation == "publish":
    os.link(first, second)
else:
    raise ValueError("Unknown Windows ZIP operation.")

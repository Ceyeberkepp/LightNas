"""List installed payload paths, without recursive deletion of user files."""
import pathlib
import re
import sys

bundle = pathlib.Path(sys.argv[1]).resolve(strict=True)
paths = set()
for name in ("app", "runtime"):
    root = bundle / name
    if not root.is_dir() or root.is_symlink():
        raise SystemExit("Missing installer payload directory")
    paths.add(root)
    paths.update(root.rglob("*"))

for path in sorted(paths, key=lambda p: (-len(p.parts), p.as_posix())):
    parts = path.relative_to(bundle).parts
    if path.is_symlink() or not all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_. -]*", p)
                                   and not p.endswith((".", " ")) for p in parts):
        raise SystemExit("Unexpected installer payload path")
    if not (path.is_dir() or path.is_file()):
        raise SystemExit("Unexpected installer payload entry")
    command = "RMDir" if path.is_dir() else "Delete"
    relative = "\\".join(parts)
    print(f'  {command} "$INSTDIR\\{relative}"')

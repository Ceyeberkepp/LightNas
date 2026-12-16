"""Bounded, non-forced cleanup of the exact private DMG used in macOS tests."""
import os
import plistlib
import re
import subprocess
import sys
import time

HDIUTIL = "/usr/bin/hdiutil"


def matching_image(data, image, mountpoint):
    images = data.get("images")
    if not isinstance(images, list):
        raise ValueError("Could not read hdiutil attachment inventory")
    same_path = lambda a, b: isinstance(a, str) and os.path.realpath(a) == os.path.realpath(b)
    matches = [item for item in images if same_path(item.get("image-path"), image)]
    if len(matches) > 1:
        raise ValueError("More than one attachment refers to the test DMG")
    if not matches:
        if any(same_path(entity.get("mount-point"), mountpoint) for item in images
               for entity in item.get("system-entities", [])) or os.path.ismount(mountpoint):
            raise ValueError("The test mountpoint is occupied by another image")
        return None
    entities = matches[0].get("system-entities", [])
    if not entities:
        raise ValueError("The test attachment did not report its device")
    dev = entities[0].get("dev-entry", "")
    if not re.fullmatch(r"/dev/disk[0-9]+", dev):
        raise ValueError("The test attachment did not identify a whole disk")
    mounts = [item.get("mount-point") for item in entities if item.get("mount-point")]
    if mounts and not any(same_path(path, mountpoint) for path in mounts):
        raise ValueError("The test DMG is not attached at the expected mountpoint")
    return dev


def run(args, *, timeout=8):
    return subprocess.run([HDIUTIL, *args], check=False, capture_output=True,
                          stdin=subprocess.DEVNULL, timeout=timeout)


def detach(image, mountpoint, call=run, pause=time.sleep, attempts=4):
    def inventory():
        response = call(["info", "-plist"], timeout=5)
        if response.returncode:
            raise RuntimeError("hdiutil could not confirm attachment state")
        return matching_image(plistlib.loads(response.stdout), image, mountpoint)

    original = inventory()
    if original is None:
        return
    for attempt in range(attempts):
        try:
            response = call(["detach", original], timeout=8)
            if response.returncode:
                print(response.stderr.decode(errors="replace").strip(), file=sys.stderr)
        except subprocess.TimeoutExpired:
            print("The test DMG detach attempt timed out.", file=sys.stderr)
        observed = inventory()
        if observed is None:
            return
        if observed != original:
            raise RuntimeError("The test attachment changed during detach; refusing to retry")
        if attempt + 1 < attempts:
            pause(attempt + 1)
    raise RuntimeError("The test DMG is still attached after non-forced detach retries")


if __name__ == "__main__":
    try:
        detach(sys.argv[1], sys.argv[2])
    except (IndexError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error))

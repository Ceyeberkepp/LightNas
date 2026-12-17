"""Boot exact #694 ISO with three blank disposable disks; stop at summary."""
import hashlib
import io
import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import time

spec = importlib.util.spec_from_file_location("gui", Path(__file__).with_name("iso-qemu-gui-dwell.py"))
gui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gui)

def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def data_row(lines, index):
    # Exact observed OCR spellings from this isolated 40/11/13 GiB fixture.
    # A device token alone (including any alias) can never select a disk.
    spellings, capacity = [
        ({"devvdb", "idevivdb"}, "11.0"),
        ({"devvdc", "idevivde", "idevivdc"}, "13.0"),
    ][index]
    hits = []
    tokens = [word for line in lines for word in line if gui.words(word[0])]
    for item in tokens:
        name = "".join(gui.words(item[0]))
        if name not in spellings:
            continue
        # PSM 11 can split one list row into separate OCR blocks.
        # Bind capacity/units to the path by visual row overlap and order,
        # never by an assumed disk position.
        _, x, y, x2, y2 = item
        h = y2 - y
        neighbors = sorted((w for w in tokens if x2 <= w[1] <= x2 + 8*h
                             and min(y2,w[4]) - max(y,w[2]) >= h/2),
                            key=lambda w: w[1])
        if [w[0] for w in neighbors[:2]] == [capacity, "GiB"]:
            hits.append(item)
    if len(hits) == 1:
        _, x, y, x2, y2 = hits[0]
        return x, y, x2, y2
    return None

def click_data_disk(display, index):
    until = time.monotonic() + 40
    while time.monotonic() < until:
        lines = display.observe(10, scale=2)
        if gui.locate(lines, "Choose blank data drives") and gui.locate(lines, "/dev/vda is protected"):
            if box := data_row(lines, index):
                x, y, x2, y2 = box
                print(f"Matched data row {index + 1} by its device token and fixture capacity", flush=True)
                display.click((x + x2) // 2, (y + y2) // 2)
                return
        time.sleep(1.5)
    raise RuntimeError(f"Could not uniquely identify data fixture row {index + 1} by path and capacity")

def verify():
    iso, digest, evidence = Path(sys.argv[1]).resolve(strict=True), sys.argv[2], Path(sys.argv[3]).resolve()
    assert sha(iso) == digest, "ISO checksum mismatch"
    print("Exact artifact ISO SHA256:", digest, flush=True)
    evidence.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lightnas-raid-qa-") as folder:
        work = Path(folder)
        disks = [work / f"blank-{i}.qcow2" for i in range(3)]
        qemu = ["qemu-system-x86_64", "-machine", "q35", "-m", "3072", "-smp", "2", "-vga", "std",
                "-display", "none", "-monitor", "none", "-no-reboot",
                "-device", "qemu-xhci,id=xhci", "-device", "usb-tablet,bus=xhci.0",
                "-cdrom", str(iso), "-boot", "once=d",
                "-qmp", f"unix:{work / 'screen.sock'},server=on,wait=off",
                "-serial", f"file:{evidence / 'live-serial.log'}", "-netdev", "user,id=lan,restrict=on", "-device", "virtio-net-pci,netdev=lan"]
        for i, (disk, size) in enumerate(zip(disks, ("40G", "11G", "13G"), strict=True)):
            subprocess.run(["qemu-img", "create", "-f", "qcow2", str(disk), size], check=True)
            qemu += ["-drive", f"file={disk},if=none,format=qcow2,id=qa{i}",
                     "-device", f"virtio-blk-pci,drive=qa{i},serial=LIGHTNASRAIDQA{i}"]
        before = [sha(p) for p in disks]
        with (evidence / "qemu.log").open("wb") as log:
            vm = subprocess.Popen(qemu, stdout=log, stderr=log)
            display = None
            try:
                display = gui.Display(vm, work / "screen.sock", evidence)
                def click(label, phrase):
                    x, y, x2, y2 = display.wait(label, phrase, scale=2)
                    display.click((x + x2) // 2, (y + y2) // 2)
                display.wait("welcome", "Welcome to LightNAS Installer", limit=420)
                display.next()
                display.wait("disk page", "Available installation drives")
                click("boot disk", "/dev/vda")
                click("data RAID button", "Plan data RAID")
                display.wait("RAID modal", "Choose blank data drives")
                display.wait("separate boot protected", "is protected")
                click_data_disk(display, 0)
                click_data_disk(display, 1)
                # Existing ISO preserves the valid Single/JBOD mode when a
                # second disk is added. Open its actual combobox and deliberately
                # choose the first planner option, then verify the result rather
                # than treating recommended text as the selected profile.
                display.wait("both disks in JBOD preview", "Btrfs about 24.0 GiB", scale=2)
                x, y, x2, y2 = display.wait("current layout combobox", "Single JBOD", scale=2)
                # Captured 1280-wide fixture: the label sits at x~20 and
                # clicking it only focuses the field. Use the distinct arrow.
                if display.width != 1280 or not 15 <= x <= 30:
                    raise RuntimeError("RAID layout control does not match captured fixture geometry")
                combo_y = (y + y2) // 2
                display.click(483, combo_y)
                until = time.monotonic() + 25
                while time.monotonic() < until:
                    lines = display.observe(8, scale=2)
                    option = gui.locate(lines, "RAID 1 Mirror")
                    stripe = gui.locate(lines, "RAID 0 Stripe")
                    if (option and stripe and combo_y < option[1] < stripe[1] <= combo_y + 58
                            and option[1] - combo_y < 30 and abs(option[0] - stripe[0]) <= 6):
                        (evidence / "expanded-layout-menu.ppm").write_bytes(
                            (evidence / "last-screen.ppm").read_bytes())
                        x, y, x2, y2 = option
                        display.click((x + x2) // 2, (y + y2) // 2)
                        print("Seen: explicit RAID 1 menu option selected", flush=True)
                        break
                    time.sleep(1)
                else:
                    raise RuntimeError("Did not identify the expanded RAID menu and explicit mirror row")
                from PIL import Image, ImageOps
                until = time.monotonic() + 45
                while time.monotonic() < until:
                    lines = display.observe(9, scale=2)
                    capacity = gui.locate(lines, "11.0 GiB before overhead")
                    protection = gui.locate(lines, "Can tolerate one disk failure")
                    if (capacity and protection and abs(capacity[1] - protection[1]) <= 8
                            and gui.locate(lines, "Choose blank data drives")
                            and (display.width, display.height) == (1280, 800)):
                        # Exact captured mirror modal button; verify its text
                        # with row-focused OCR before clicking the bounded box.
                        with Image.open(evidence / "last-screen.ppm") as frame:
                            crop = ImageOps.autocontrast(frame.crop((320, 230, 413, 261)).convert("L"))
                            payload = io.BytesIO()
                            crop.resize((480, 145)).save(payload, format="PNG")
                        result = subprocess.run(["tesseract", "stdin", "stdout", "--psm", "7"],
                                                input=payload.getvalue(), capture_output=True, timeout=10)
                        if result.returncode == 0 and gui.words(result.stdout.decode()) == ["save", "plan"]:
                            (evidence / "mirror-before-save.ppm").write_bytes(
                                (evidence / "last-screen.ppm").read_bytes())
                            print("PASS: explicit RAID 1 preview, before Save plan", flush=True)
                            display.click(366, 245)
                            break
                    time.sleep(1)
                else:
                    raise RuntimeError("Could not confirm mirror preview and Save plan together")
                display.wait("saved plan", "RAID 1 Mirror 2 data drives", "RAID 1 Mirror 2 data drive", scale=2)
                display.next()
                display.wait("regional settings", "Regional Settings")
                display.next()
                display.wait("administrator account", "Administrator Account")
                display.field("Password 6 minimum", "lightnasqaguest")
                display.key("tab")
                for character in "lightnasqaguest":
                    display.key(character)
                display.next()
                display.wait("network settings", "Network Configuration")
                display.next()
                display.wait("installation summary", "Installation Summary")
                display.wait("review data RAID", "RAID 1 Mirror 2 data drives", "RAID 1 Mirror 2 data drive", scale=2)
                display.wait("review separate boot disk", "/dev/vda", scale=2)
                # Never invoke the summary's install action.
            finally:
                if display:
                    try:
                        display.command("quit")
                    except (OSError, EOFError, RuntimeError):
                        pass
                try:
                    vm.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    vm.kill()
                    vm.wait()
                if display:
                    display.close()
                assert [sha(p) for p in disks] == before, "One or more disk images changed before confirmation"
                print("PASS: all three raw disk image SHA-256 hashes unchanged", flush=True)
        print("PASS: separate boot plus two Btrfs RAID 1 disks reviewed; all three disk images unchanged")

if __name__ == "__main__":
    verify()

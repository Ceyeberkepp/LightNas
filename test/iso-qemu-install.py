#!/usr/bin/env python3
"""Destructive-install qualification confined to a disposable QEMU disk.

Boot the *actual* release ISO kernel/initrd into a serial maintenance shell,
run the unmodified native installer on a newly created virtual disk, then boot
that disk without the ISO and verify HTTPS answers on the forwarded host port.

Never pass a host disk or a pre-existing disk. Not run inside the shipped ISO.
"""
from pathlib import Path
import importlib.util
import os
import pexpect
import re
import json
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


def run(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE).stdout


def extract_boot_image(iso, folder):
    """Extract /live with the same xorriso operation used by ISO CI."""
    live_dir = folder / "live"
    run("xorriso", "-osirrox", "on", "-indev", str(iso),
        "-extract", "/live", str(live_dir))
    kernels = sorted((p for p in live_dir.glob("vmlinuz*") if p.is_file()), key=lambda p: p.name)
    initrds = sorted((p for p in live_dir.glob("initrd*") if p.is_file()), key=lambda p: p.name)
    if not kernels or not initrds:
        raise RuntimeError("ISO extraction missing kernel or initrd: " +
                           repr([p.name for p in live_dir.iterdir()]))
    return kernels[0], initrds[0]

def spawn_qemu(args, log_path):
    log = log_path.open("w", encoding="utf-8", buffering=1)
    child = pexpect.spawn(args[0], args[1:], encoding="utf-8",
                          codec_errors="replace", timeout=60)
    child.logfile_read = log
    return child, log


def tail(path, length=7000):
    try:
        return path.read_text(encoding="utf-8", errors="replace")[-length:]
    except OSError:
        return "(no log available)"


def probe_live_shell(child, log):
    # Probe output differs from the *literal* text sent to the terminal, so
    # echoed input alone cannot accidentally make the test pass.
    marker = "LIGHTNAS_E2E_READY:111"
    for _ in range(45):
        if not child.isalive():
            raise RuntimeError("Live QEMU exited before shell: " + tail(log))
        child.sendline("printf '\\nLIGHTNAS_E2E_READY:%s\\n' \"$((37*3))\"")
        try:
            child.expect_exact(marker, timeout=8)
            return
        except pexpect.TIMEOUT:
            time.sleep(1)
    raise RuntimeError("Live ISO never reached interactive serial shell: " + tail(log))


def run_installer(child, log):
    # These are commands inside the disposable guest. Nothing on the runner's
    # own disks is opened, partitioned or formatted.
    child.sendline(
        "mountpoint -q /proc || mount -t proc proc /proc; "
        "mountpoint -q /sys || mount -t sysfs sysfs /sys; "
        "mountpoint -q /dev || mount -t devtmpfs devtmpfs /dev; "
        "echo '=== live kernel filesystem diagnostics ==='; "
        "uname -r; ls -la /lib/modules /usr/lib/modules 2>&1; "
        "find /lib/modules -maxdepth 3 -type d 2>/dev/null | head -25; "
        "modprobe ext4 && modprobe vfat && grep -w ext4 /proc/filesystems && "
        "grep -w vfat /proc/filesystems; fs_ret=$?; "
        "if [ \"$fs_ret\" -ne 0 ]; then "
        "echo 'LIGHTNAS_E2E_MODULE_PREFLIGHT_FAILED'; "
        "printf '\\nLIGHTNAS_E2E_INSTALL_EXIT:%s\\n' \"$fs_ret\"; "
        "else "
        "printf %s test-password-2026 >/run/lightnas-lab-password; "
        "chmod 600 /run/lightnas-lab-password; "
        "LIGHTNAS_ERASE_CONFIRM=CONFIRM_ERASE:/dev/vda "
        "LIGHTNAS_INSTALL_ADMIN=admin "
        "LIGHTNAS_INSTALL_PASSWORD_FILE=/run/lightnas-lab-password "
        "LIGHTNAS_INSTALL_HOSTNAME=lightnas-lab "
        "LIGHTNAS_INSTALL_FQDN=lightnas-lab.fixture.invalid "
        "LIGHTNAS_INSTALL_TIMEZONE=Etc/UTC "
        "/bin/bash /opt/lightnas/scripts/lightnas-native-install.sh /dev/vda "
        ">/run/lightnas-lab-install.log 2>&1; "
        "ret=$?; tail -n 55 /run/lightnas-lab-install.log; "
        "printf '\\nLIGHTNAS_E2E_INSTALL_EXIT:%s\\n' \"$ret\"; fi"
    )
    try:
        child.expect(r"LIGHTNAS_E2E_INSTALL_EXIT:([0-9]+)", timeout=1200)
    except (pexpect.TIMEOUT, pexpect.EOF) as exc:
        raise RuntimeError("Native installer did not finish: " + tail(log)) from exc
    if int(child.match.group(1)) != 0:
        raise RuntimeError("Native installer exited unsuccessfully: " + tail(log))
    child.sendline("sync")
    time.sleep(4)


def drain_installed_console(child, budget=65536):
    """pexpect only writes logfile_read when it consumes the PTY."""
    remaining = budget
    while remaining > 0:
        try:
            piece = child.read_nonblocking(size=min(4096, remaining), timeout=0)
        except (pexpect.TIMEOUT, pexpect.EOF):
            break
        if not piece:
            break
        remaining -= len(piece)


def verify_https(child, log, timeout=600):
    end = time.monotonic() + timeout
    context = ssl._create_unverified_context()
    url = "https://127.0.0.1:13080/"
    last_error = "no connection attempted"
    while time.monotonic() < end:
        drain_installed_console(child)
        if not child.isalive():
            raise RuntimeError("Installed OS stopped before HTTPS response: " + tail(log))
        try:
            with urllib.request.urlopen(url, context=context, timeout=4) as response:
                print(f"HTTPS smoke PASS: {response.status} from installed LightNAS", flush=True)
                return
        except urllib.error.HTTPError as exc:
            # Login pages can respond with 401/403; any valid HTTP response
            # proves the installed HTTPS listener answered.
            print(f"HTTPS smoke PASS: {exc.code} from installed LightNAS", flush=True)
            return
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = str(exc)
            wait_until = min(end, time.monotonic() + 5)
            # Keep the serial PTY moving while the guest starts.
            while time.monotonic() < wait_until:
                drain_installed_console(child)
                time.sleep(0.1)
    drain_installed_console(child)
    raise RuntimeError(f"Installed OS did not serve HTTPS on port 3080 ({last_error}). Console: " + (tail(log) or "(no serial output)"))



def verify_installer_admin_https():
    # This string is an integration-test fixture only, not an operator secret.
    password = "test-password-2026"
    context = ssl._create_unverified_context()
    origin = "https://127.0.0.1:13080"
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=context))
    req = urllib.request.Request(origin + "/api/login",
        data=json.dumps({"username": "admin", "password": password}).encode(),
        headers={"Content-Type": "application/json", "Origin": origin,
                 "X-LightNAS-Request": "1"}, method="POST")
    try:
        opener.open(origin + "/api/overview", timeout=8).close()
        raise RuntimeError("Unauthenticated overview unexpectedly accessible")
    except urllib.error.HTTPError as exc:
        if exc.code not in (401, 403) or b"lightnas-lab.fixture.invalid" in exc.read():
            raise RuntimeError("Installed identity not protected by sign-in") from exc
    with opener.open(req, timeout=15) as response:
        if response.status != 200 or not response.headers.get("Set-Cookie"):
            raise RuntimeError("Fresh installer administrator could not sign in to HTTPS")
        cookie = response.headers["Set-Cookie"].split(";", 1)[0]
    with opener.open(urllib.request.Request(origin + "/api/overview",
        headers={"Cookie": cookie, "X-LightNAS-Request": "1"}), timeout=35) as response:
        appliance = json.load(response)["appliance"]
    if (appliance.get("installedHostname"), appliance.get("installedFqdn"), appliance.get("timezone")) != (
            "lightnas-lab", "lightnas-lab.fixture.invalid", "Etc/UTC"):
        raise RuntimeError("Authenticated installed identity did not match native setup")
    print("Installed identity PASS: short hostname and full hostname separated; appliance time zone retained", flush=True)


def isolated_prompt_row(frame, run_ocr=subprocess.run, budget=20):
    """Read whole physical text rows, independently of sparse-screen OCR."""
    from PIL import Image, ImageOps
    with Image.open(frame) as opened:
        gray = opened.convert("L")
    # Installed Linux console is bright text on a dark framebuffer.
    # Do not attempt to infer that a graphical display is a console.
    hist = gray.histogram()
    if sum(hist[:48]) < gray.width * gray.height * .80:
        return False
    mask = gray.point(lambda pixel: 255 if pixel >= 118 else 0)
    projection = mask.getprojection()[1]
    bands = []
    for y, active in enumerate(projection):
        if active and (not bands or y - bands[-1][1] > 3):
            bands.append([y, y])
        elif active:
            bands[-1][1] = y
    deadline = time.monotonic() + budget
    with tempfile.TemporaryDirectory(prefix="ln-console-row-") as temporary:
        raster = Path(temporary) / "row.png"
        for top, bottom in reversed(bands[-6:]):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if not 6 <= bottom - top + 1 <= 40:
                continue
            row = mask.crop((0, top, mask.width, bottom + 1))
            box = row.getbbox()
            if box is None or box[0] > 32 or box[2] - box[0] > 520:
                continue
            row = ImageOps.invert(row.crop(box))
            row = row.resize((row.width * 3, row.height * 3), Image.Resampling.LANCZOS)
            ImageOps.expand(row, border=16, fill=255).save(raster)
            try:
                proc = run_ocr(["tesseract", str(raster), "stdout", "--psm", "7"],
                               capture_output=True, text=True, timeout=min(7, remaining),
                               check=True, env={**os.environ, "OMP_THREAD_LIMIT": "1"})
            except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
                # A skipped row cannot establish a prompt. Try other rows/frames.
                continue
            result = proc.stdout.strip().lower()
            # Full line and colon: a banner mentioning login does not count.
            if re.fullmatch(r"lightnas[- ]lab(?:[.]fixture[.]invalid)?\s+login\s*:", result):
                return True
    return False


def check_isolated_prompt_row():
    from PIL import Image, ImageDraw, ImageFont
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 18)
    with tempfile.TemporaryDirectory(prefix="ln-console-ocr-unit-") as temporary:
        target = Path(temporary) / "synthetic.png"
        for lines, want in [
            (["LightNAS appliance login", "Web Console: https://127.0.0.1:3080", "lightnas-lab login:"], True),
            (["LightNAS appliance login", "lightnas-lab", "login:"], False),
            (["To manage your account, see the lightnas-lab login:"], False),
        ]:
            img = Image.new("L", (800, 480))
            draw = ImageDraw.Draw(img)
            for i, line in enumerate(lines):
                draw.text((8, 30 * i), line, font=font, fill=220)
            img.save(target)
            assert isolated_prompt_row(target) is want, (lines, want)
        img = Image.new("L", (800, 480))
        draw = ImageDraw.Draw(img)
        draw.text((8, 30), "lightnas-lab login:", font=font, fill=220)
        draw.text((8, 65), "unrelated row", font=font, fill=220)
        img.save(target)
        calls = []
        def first_row_times_out(args, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                raise subprocess.TimeoutExpired(args, kwargs["timeout"])
            return subprocess.run(args, **kwargs)
        assert isolated_prompt_row(target, run_ocr=first_row_times_out)
        assert len(calls) == 2
        assert all(c["env"]["OMP_THREAD_LIMIT"] == "1" for c in calls)

def verify_installed_vga(child, endpoint, scratch):
    spec = importlib.util.spec_from_file_location("iso_gui", Path(__file__).with_name("iso-qemu-gui-dwell.py"))
    gui = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gui)

    class Guest:
        def poll(self):
            return None if child.isalive() else 1

    display = gui.Display(Guest(), endpoint, scratch)
    ppm = scratch / "pre-login-frame.ppm"
    try:
        display.key("ctrl", "alt", "f1")
        end = time.monotonic() + 95
        frames = 0
        while frames < 12 and time.monotonic() < end:
            drain_installed_console(child)
            display.command("screendump", filename=str(ppm))
            frames += 1
            if isolated_prompt_row(ppm, budget=min(20, max(0, end - time.monotonic()))):
                print("Installed VGA prompt observed; stopped before entering credentials.", flush=True)
                return
            time.sleep(2)
        raise RuntimeError("Installed VGA prompt not confirmed by whole-row OCR; no console credentials entered.")
    finally:
        ppm.unlink(missing_ok=True)
        display.close()


def main():
    if sys.argv[1:] == ["--check-console-ocr"]:
        check_isolated_prompt_row()
        print("Console OCR check PASS: accepts exact prompt, rejects banner and split rows, and tolerates one row timeout", flush=True)
        return
    if len(sys.argv) != 2:
        raise SystemExit("usage: iso-qemu-install.py <LightNAS-amd64.iso>")
    iso = Path(sys.argv[1]).resolve(strict=True)
    if iso.suffix != ".iso":
        raise SystemExit("Only a built ISO artifact is accepted")
    with tempfile.TemporaryDirectory(prefix="lightnas-qemu-e2e-") as tmp:
        work = Path(tmp)
        kernel, initrd = extract_boot_image(iso, work)
        disk = work / "DISPOSABLE-ONLY.qcow2"
        run("qemu-img", "create", "-f", "qcow2", str(disk), "40G")
        common = [
            "qemu-system-x86_64", "-machine", "q35",
            "-m", "3072", "-smp", "2", "-display", "none",
            "-monitor", "none", "-serial", "stdio", "-no-reboot",
            "-drive", f"file={disk},if=virtio,format=qcow2",
        ]
        install_args = common + [
            "-cdrom", str(iso), "-kernel", str(kernel), "-initrd", str(initrd),
            "-append", "boot=live components console=ttyS0,115200n8 "
                       "init=/bin/bash hostname=lightnas-lab",
        ]
        live_log = work / "live-install-serial.log"
        vm, log = spawn_qemu(install_args, live_log)
        try:
            print("Booting real LightNAS ISO with disposable 40 GB QEMU disk...", flush=True)
            probe_live_shell(vm, live_log)
            run_installer(vm, live_log)
            print("Native disk install PASS. Booting installed disk without ISO...", flush=True)
        finally:
            vm.terminate(force=True)
            log.close()

        console_qmp = work / "installed-vga.sock"
        boot_args = common + [
            "-vga", "std", "-qmp", f"unix:{console_qmp},server=on,wait=off",
            "-netdev", "user,id=lan,hostfwd=tcp:127.0.0.1:13080-:3080",
            "-device", "virtio-net-pci,netdev=lan",
        ]
        boot_log = work / "installed-boot-serial.log"
        vm, log = spawn_qemu(boot_args, boot_log)
        try:
            verify_https(vm, boot_log)
            verify_installer_admin_https()
            verify_installed_vga(vm, console_qmp, work)
        finally:
            vm.terminate(force=True)
            log.close()
        print("Disposable disk, HTTPS and pre-credential VGA observation completed; console authentication not run", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Disposable VGA observation failed: {exc}", file=sys.stderr)
        raise

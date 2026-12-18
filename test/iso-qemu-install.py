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
        "printf %s test-password-2026 >/run/lightnas-ci-password; "
        "chmod 600 /run/lightnas-ci-password; "
        "LIGHTNAS_ERASE_CONFIRM=CONFIRM_ERASE:/dev/vda "
        "LIGHTNAS_INSTALL_ADMIN=admin "
        "LIGHTNAS_INSTALL_PASSWORD_FILE=/run/lightnas-ci-password "
        "LIGHTNAS_INSTALL_HOSTNAME=lightnas-ci "
        "LIGHTNAS_INSTALL_FQDN=lightnas-ci.fixture.invalid "
        "LIGHTNAS_INSTALL_TIMEZONE=Etc/UTC "
        "/bin/bash /opt/lightnas/scripts/lightnas-native-install.sh /dev/vda "
        ">/run/lightnas-ci-install.log 2>&1; "
        "ret=$?; tail -n 55 /run/lightnas-ci-install.log; "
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
        if exc.code not in (401, 403) or b"lightnas-ci.fixture.invalid" in exc.read():
            raise RuntimeError("Installed identity not protected by sign-in") from exc
    with opener.open(req, timeout=15) as response:
        if response.status != 200 or not response.headers.get("Set-Cookie"):
            raise RuntimeError("Fresh installer administrator could not sign in to HTTPS")
        cookie = response.headers["Set-Cookie"].split(";", 1)[0]
    with opener.open(urllib.request.Request(origin + "/api/overview",
        headers={"Cookie": cookie, "X-LightNAS-Request": "1"}), timeout=35) as response:
        appliance = json.load(response)["appliance"]
    if (appliance.get("installedHostname"), appliance.get("installedFqdn"), appliance.get("timezone")) != (
            "lightnas-ci", "lightnas-ci.fixture.invalid", "Etc/UTC"):
        raise RuntimeError("Authenticated installed identity did not match native setup")
    print("Installed identity PASS: short hostname and full hostname separated; appliance time zone retained", flush=True)

def console_ocr_lines(blocks, words):
    """Fuse only neighboring OCR words on the same physical text row."""
    rows = []
    for token in sorted((token for block in blocks for token in block),
                        key=lambda token: ((token[2] + token[4]) / 2, token[1])):
        top, bottom = token[2], token[4]
        if bottom <= top:
            continue
        for row in rows:
            ref_top, ref_bottom = row[0][2], row[0][4]
            overlap = min(bottom, ref_bottom) - max(top, ref_top)
            if overlap * 2 >= min(bottom - top, ref_bottom - ref_top):
                row.append(token)
                break
        else:
            rows.append([token])
    plain = []
    for row in rows:
        chunk = []
        previous_end = None
        for text, left, top, right, bottom in sorted(row, key=lambda token: token[1]):
            if chunk and left - previous_end > max(18, 2 * (bottom - top)):
                plain.append(" ".join(words(" ".join(chunk))))
                chunk = []
            chunk.append(text)
            previous_end = right
        if chunk:
            plain.append(" ".join(words(" ".join(chunk))))
    return [line for line in plain if line]


def check_console_ocr_lines():
    tokenize = lambda value: re.findall(r"[a-z0-9]+", value.lower())
    hostname = ("lightnas-ci", 2, 36, 82, 49)
    prompt = ("login:", 89, 37, 134, 50)
    pattern = r"lightnas ci login"
    assert re.fullmatch(pattern, console_ocr_lines([[prompt], [hostname]], tokenize)[-1])
    separate_row = ("login:", 89, 55, 134, 68)
    distant_word = ("login:", 200, 37, 245, 50)
    for word in (separate_row, distant_word):
        assert not any(re.fullmatch(pattern, line) for line in console_ocr_lines([[word], [hostname]], tokenize))


def verify_installed_vga(child, endpoint, scratch):
    # Use the shipped VGA/getty, not a test-added ttyS0 or modified GRUB.
    spec = importlib.util.spec_from_file_location("iso_gui", Path(__file__).with_name("iso-qemu-gui-dwell.py"))
    gui = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gui)

    class Guest:
        def poll(self):
            return None if child.isalive() else 1

    # Captures stay only in the temporary VM directory, never uploaded.
    display = gui.Display(Guest(), endpoint, scratch)
    try:
        def wait_frame(stage, match, timeout=45, report_initial=False):
            observations = set()
            until = time.monotonic() + timeout
            while time.monotonic() < until:
                drain_installed_console(child)
                lines = display.observe(min(10, max(.1, until - time.monotonic())), scale=2)
                plain = console_ocr_lines(lines, gui.words)
                if report_initial:
                    observations.add("ocr-text" if plain else "no-ocr-text")
                    if any("lightnas appliance" in row for row in plain):
                        observations.add("appliance-banner")
                    if any("web console" in row for row in plain):
                        observations.add("web-console-banner")
                    if any(re.search(r"\blogin\b", row) for row in plain):
                        observations.add("login-word")
                    if any(re.search(r"\blightnas ci\b", row) for row in plain):
                        observations.add("fixture-hostname")
                    if any("emergency mode" in row for row in plain):
                        observations.add("emergency-mode")
                if match(plain):
                    print(f"Installed VGA observed: {stage}", flush=True)
                    return
                time.sleep(.5)
            # Don't log captured pixels or OCR text from the console.
            if report_initial:
                print("Installed VGA initial classifications: " + ", ".join(sorted(observations)), flush=True)
            raise RuntimeError(f"Installed VGA did not confirm {stage}")

        def enter(text):
            codes = {" ": "spc", "-": "minus"}
            for char in text:
                if char in codes:
                    display.key(codes[char])
                elif char.isascii() and char.isalnum():
                    display.key(*(("shift", char.lower()) if char.isupper() else (char,)))
                else:
                    raise RuntimeError("Unexpected fixture keyboard character")
            display.key("ret")

        def last(lines, pattern):
            return bool(lines and re.fullmatch(pattern, lines[-1]))

        # Start at a genuine login prompt, then prove an incorrect password
        # is refused before exercising the installer credentials.
        # Select the shipped VT1 in the disposable VM. Never type credentials
        # unless OCR confirms the fixture hostname and the actual login prompt.
        display.key("ctrl", "alt", "f1")
        login = r"lightnas ci(?: fixture invalid)? login"
        wait_frame("named console login prompt", lambda rows: last(rows, login), timeout=120, report_initial=True)
        enter("admin")
        wait_frame("masked password prompt", lambda rows: last(rows, r"password"))
        enter("wrong-console-fixture")
        wait_frame("wrong password refused", lambda rows: any("login incorrect" in r for r in rows))
        wait_frame("login prompt after refusal", lambda rows: last(rows, login))
        enter("admin")
        wait_frame("fresh masked password prompt", lambda rows: last(rows, r"password"))
        enter("test-password-2026")
        wait_frame("administrator shell", lambda rows: last(rows, r"admin lightnas ci.*"))
        enter("id -un")
        wait_frame("admin account identity", lambda rows: "admin" in rows and last(rows, r"admin lightnas ci.*"))
        enter("sudo -k")
        wait_frame("administrator shell after sudo cache reset",
                   lambda rows: any("sudo k" in r for r in rows) and last(rows, r"admin lightnas ci.*"))
        enter("sudo id -u")
        wait_frame("sudo password prompt", lambda rows: last(rows, r"sudo password for admin"))
        enter("test-password-2026")
        wait_frame("sudo returned effective uid zero",
                   lambda rows: "0" in rows and last(rows, r"admin lightnas ci.*"))
        enter("sudo passwd -S root")
        wait_frame("root account locked", lambda rows: any(r.startswith("root l ") for r in rows)
                   and last(rows, r"admin lightnas ci.*"))
        print("Fresh administrator PASS: installed VGA rejects wrong password; same install credential works over HTTPS and console; named sudo works and root remains locked", flush=True)
    finally:
        display.close()


def main():
    if sys.argv[1:] == ["--check-console-ocr"]:
        check_console_ocr_lines()
        print("Console OCR check PASS: joins only adjacent same-row words", flush=True)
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
                       "init=/bin/bash hostname=lightnas-ci",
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
        print("LightNAS ISO end-to-end qualification PASSED", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"LightNAS end-to-end qualification FAILED: {exc}", file=sys.stderr)
        raise

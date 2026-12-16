#!/usr/bin/env python3
"""Destructive-install qualification confined to a disposable QEMU disk.

Boot the *actual* release ISO kernel/initrd into a serial maintenance shell,
run the unmodified native installer on a newly created virtual disk, then boot
that disk without the ISO and verify HTTPS answers on the forwarded host port.

Never pass a host disk or a pre-existing disk. Not run inside the shipped ISO.
"""
from pathlib import Path
import base64
import json
import os
import pexpect
import re
import shutil
import shlex
import socket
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


BOOT_PROBE_CLASSIFIER = '''#!/usr/bin/python3
"""Disposable CI boot probe: print fixed tags only, never journal lines."""
import re
import subprocess

PATTERNS = {
    "MODULE_NOT_FOUND": r"\\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)\\b|Cannot find (?:package|module)",
    "MISSING_FILE": r"\\bENOENT\\b",
    "PERMISSION_DENIED": r"\\b(?:EACCES|EPERM)\\b|Permission denied",
    "ADDRESS_IN_USE": r"\\bEADDRINUSE\\b",
    "BIND_ADDRESS_UNAVAILABLE": r"\\bEADDRNOTAVAIL\\b",
    "TLS_INITIALIZATION": r"\\bERR_(?:OSSL|SSL|TLS)_[A-Z0-9_]+",
    "DATABASE_INITIALIZATION": r"\\bSQLITE_(?:CANTOPEN|CORRUPT|BUSY|READONLY|NOTADB)\\b",
    "JS_STARTUP_ERROR": r"\\b(?:SyntaxError|ReferenceError|TypeError|RangeError)\\b",
    "SYSTEMD_EXEC_ERROR": r"\\bstatus=203/EXEC\\b",
    "SYSTEMD_START_LIMIT": r"\\bStart request repeated too quickly\\b",
}

def classify(journal):
    return [tag for tag, pattern in PATTERNS.items() if re.search(pattern, journal)]

def main():
    try:
        result = subprocess.run(
            ["/usr/bin/journalctl", "--boot", "--unit=lightnas.service",
             "--lines=80", "--no-pager", "--output=cat"],
            capture_output=True, timeout=5, check=True,
        )
        tags = classify(result.stdout[-65536:].decode("utf-8", errors="replace"))
    except (OSError, subprocess.SubprocessError):
        tags = ["JOURNAL_UNAVAILABLE"]
    print("CI_BOOT_ERROR_CLASSES=" + (",".join(tags) if tags else "UNCLASSIFIED"))

if __name__ == "__main__":
    main()
'''


BOOT_PROBE_SERVICE = r"""[Unit]
Description=LightNAS CI read-only boot probe
After=lightnas.service

[Service]
Type=oneshot
TimeoutStartSec=25s
TTYPath=/dev/ttyS0
StandardOutput=tty
StandardError=tty
ExecStart=/usr/bin/echo LIGHTNAS_CI_BOOT_PROBE
ExecStart=-/usr/bin/systemctl show lightnas.service -p ActiveState -p SubState -p Result -p ExecMainStatus
ExecStart=-/usr/bin/python3 /etc/systemd/system/lightnas-ci-boot-probe.py
ExecStart=-/usr/bin/ss -H -ltn sport = :3080
ExecStart=-/usr/bin/curl --silent --show-error --insecure --max-time 4 --output /dev/null --write-out CI_LOOPBACK_HTTP=%%{http_code}\n https://127.0.0.1:3080/
"""

BOOT_PROBE_TIMER = """[Unit]
Description=Periodically report LightNAS startup status in the disposable CI VM

[Timer]
OnBootSec=90s
OnUnitActiveSec=120s
AccuracySec=1s

[Install]
WantedBy=timers.target
"""


def stage_boot_probe(child):
    """Install diagnostic-only systemd units in the newly created QEMU disk."""
    # This is sent only to the trusted live shell on the known fixture VM.
    # The installer put the root filesystem in partition 3 of the scratch
    # disk. Check both the partition label and fixture hostname before writing.
    service = base64.b64encode(BOOT_PROBE_SERVICE.encode()).decode()
    timer = base64.b64encode(BOOT_PROBE_TIMER.encode()).decode()
    classifier = base64.b64encode(BOOT_PROBE_CLASSIFIER.encode()).decode()
    cleanup = 'mountpoint -q "$root" && umount "$root"; rmdir "$root"'
    script = (
        '( set -e; root=$(mktemp -d /run/lightnas-ci-probe.XXXXXX); '
        f"trap {shlex.quote(cleanup)} EXIT; "
        'test "$(blkid -s PARTLABEL -o value /dev/vda3)" = "LightNAS System"; '
        'mount -t ext4 -o nodev,nosuid,noexec /dev/vda3 "$root"; '
        'test "$(cat "$root/etc/hostname")" = "lightnas-ci"; '
        'units="$root/etc/systemd/system"; test -d "$units"; '
        'mkdir -p "$units/timers.target.wants"; '
        f'printf %s {service} | base64 -d >"$units/lightnas-ci-boot-probe.service"; '
        f'printf %s {timer} | base64 -d >"$units/lightnas-ci-boot-probe.timer"; '
        f'printf %s {classifier} | base64 -d >"$units/lightnas-ci-boot-probe.py"; '
        'ln -s ../lightnas-ci-boot-probe.timer "$units/timers.target.wants/lightnas-ci-boot-probe.timer"; '
        'sync; umount "$root"; '
        r'printf "\nLIGHTNAS_CI_PROBE_STAGE:%s\n" "$((19*7))" ); '
        r'rc=$?; printf "\nLIGHTNAS_CI_PROBE_RC:%s\n" "$rc"'
    )
    child.sendline(script)
    child.expect(r"LIGHTNAS_CI_PROBE_RC:([0-9]+)", timeout=30)
    if int(child.match.group(1)) != 0 or "LIGHTNAS_CI_PROBE_STAGE:133" not in child.before:
        raise RuntimeError("fixture boot probe did not install")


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


def save_boot_evidence(endpoint, boot_log, evidence_dir):
    """Save only disk-boot diagnostics from the disposable guest."""
    evidence_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(boot_log, evidence_dir / "installed-boot-serial.log")
    screen = evidence_dir / "installed-boot.ppm"
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(3)
        connection.connect(str(endpoint))
        with connection.makefile("rwb") as stream:
            banner = json.loads(stream.readline(65536))
            if "QMP" not in banner:
                raise ValueError("invalid QEMU monitor banner")
            for request in (
                {"execute": "qmp_capabilities"},
                {"execute": "screendump", "arguments": {"filename": str(screen.resolve())}},
            ):
                stream.write(json.dumps(request).encode() + b"\n")
                stream.flush()
                for _ in range(32):
                    response = json.loads(stream.readline(65536))
                    if "error" in response:
                        raise RuntimeError("QEMU monitor could not capture the boot screen")
                    if "return" in response:
                        break
                else:
                    raise RuntimeError("QEMU monitor did not respond")
    if not screen.is_file():
        raise RuntimeError("QEMU did not produce a boot screen")


def main():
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
            if os.environ.get("LIGHTNAS_ISO_BOOT_EVIDENCE"):
                try:
                    stage_boot_probe(vm)
                except (RuntimeError, pexpect.TIMEOUT, pexpect.EOF) as exc:
                    print(f"Optional guest boot probe not installed: {exc}", file=sys.stderr)
            print("Native disk install PASS. Booting installed disk without ISO...", flush=True)
        finally:
            vm.terminate(force=True)
            log.close()

        monitor = work / "diskboot.qmp"
        boot_args = common + [
            "-qmp", f"unix:{monitor},server=on,wait=off",
            "-netdev", "user,id=lan,hostfwd=tcp:127.0.0.1:13080-:3080",
            "-device", "virtio-net-pci,netdev=lan",
        ]
        boot_log = work / "installed-boot-serial.log"
        vm, log = spawn_qemu(boot_args, boot_log)
        try:
            verify_https(vm, boot_log)
        except Exception:
            log.flush()
            if evidence_dir := os.environ.get("LIGHTNAS_ISO_BOOT_EVIDENCE"):
                try:
                    save_boot_evidence(monitor, boot_log, Path(evidence_dir))
                except (OSError, ValueError, RuntimeError) as capture_error:
                    print(f"Disk-boot evidence capture incomplete: {capture_error}", file=sys.stderr)
            raise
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

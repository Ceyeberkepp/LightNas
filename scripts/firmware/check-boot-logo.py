#!/usr/bin/env python3
"""Require the custom logo to actually appear in a running QEMU framebuffer."""
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from PIL import Image, ImageChops

artifact = Path(sys.argv[1]).resolve()
profile_file = artifact / "PROFILE"
profile = profile_file.read_text().strip() if profile_file.exists() else "standard"
if profile not in ("standard", "secure"):
    raise RuntimeError("Invalid firmware profile")
secure_args = ["-global", "driver=cfi.pflash01,property=secure,value=on"] if profile == "secure" else []
logo = Image.open(artifact / "Logo.bmp").convert("RGB")
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    vars_file = root / "vars.fd"
    shutil.copyfile(artifact / "OVMF_VARS.fd", vars_file)
    qmp = root / "qmp.sock"
    screenshot = root / "screen.ppm"
    process = subprocess.Popen([
        "qemu-system-x86_64", "-machine", "q35,accel=tcg,smm=on" if profile == "secure" else "q35,accel=tcg", "-m", "512",
        *secure_args,
        "-drive", f"if=pflash,format=raw,readonly=on,file={artifact / 'OVMF_CODE.fd'}",
        "-drive", f"if=pflash,format=raw,file={vars_file}",
        "-display", "none", "-vga", "std", "-nic", "none",
        "-qmp", f"unix:{qmp},server=on,wait=off", "-no-reboot",
    ])
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            for _ in range(100):
                try:
                    connection.connect(str(qmp))
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    time.sleep(.1)
            else:
                raise RuntimeError("QEMU monitor did not start")
            connection.settimeout(10)
            with connection.makefile("rwb") as monitor:
                json.loads(monitor.readline())
                def execute(command, arguments=None):
                    request = {"execute": command}
                    if arguments:
                        request["arguments"] = arguments
                    monitor.write((json.dumps(request)+"\n").encode())
                    monitor.flush()
                    while True:
                        line = monitor.readline()
                        if not line:
                            raise RuntimeError("QEMU monitor disconnected")
                        response = json.loads(line)
                        if "return" in response:
                            return response["return"]
                        if "error" in response:
                            raise RuntimeError(str(response["error"]))
                execute("qmp_capabilities")
                deadline = time.monotonic()+90
                while time.monotonic() < deadline:
                    try:
                        execute("screendump", {"filename": str(screenshot)})
                    except RuntimeError:
                        time.sleep(.15)
                        continue
                    with Image.open(screenshot) as raw:
                        screen = raw.convert("RGB")
                    # EDK2 LogoDxe places the BMP at the center of the screen.
                    for dx in (-1,0,1):
                        for dy in (-1,0,1):
                            x=(screen.width-logo.width)//2+dx
                            y=(screen.height-logo.height)//2+dy
                            if x<0 or y<0:
                                continue
                            region=screen.crop((x,y,x+logo.width,y+logo.height))
                            if ImageChops.difference(region,logo).getbbox() is None:
                                screen.save(artifact / "boot-proof.png")
                                print("Verified LightNAS firmware logo in QEMU guest framebuffer.")
                                sys.exit(0)
                    time.sleep(.15)
                raise RuntimeError("Branded firmware did not display its exact logo within 90 seconds")
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

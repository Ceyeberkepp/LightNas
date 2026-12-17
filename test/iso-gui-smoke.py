#!/usr/bin/env python3
"""Non-destructive GUI smoke test; requires Xvfb and Tk."""
import importlib.util
import os
from pathlib import Path
import tkinter as tk
import subprocess
import time

source = Path(__file__).resolve().parents[1] / "scripts/lightnas-guided-installer.py"
spec = importlib.util.spec_from_file_location("lightnas_installer", source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

# Never rely on real disks or trigger the destructive installation subprocess.
module.Wizard.detect_network = staticmethod(lambda: [{"name": "eth0", "type": "ethernet", "mac": "52:54:00:12:34:56", "addresses": ["10.18.0.25/16"], "gateway": "10.18.0.1", "dns": ["10.18.0.10"]}])
module.available_disks = lambda: [
    {"type": "disk", "path": "/dev/lightnas-TEST-ONLY", "size": 40 * 1024**3, "model": "Smoke Disk", "ro": False, "rm": False}
]
root = tk.Tk()
try:
    wizard = module.Wizard(root)
    root.update()
    assert wizard.logo_image is not None, "Branded asset is missing or could not be loaded"
    assert (root.winfo_width(), root.winfo_height()) == (
        root.winfo_screenwidth(), root.winfo_screenheight()
    ), "The installer did not fill the detected screen"
    assert (root.winfo_x(), root.winfo_y()) == (0, 0)
    assert wizard.step == 0
    assert wizard.theme == "light", "Light Mode must be the installation default"
    assert wizard.next_btn.cget("state") == "normal"
    # Switching appearance must preserve entered credentials and current page.
    wizard.username.set("testadmin")
    wizard.hostname.set("lightnas01")
    wizard = wizard.toggle_theme()
    root.update()
    assert wizard.theme == "dark"
    assert wizard.username.get() == "testadmin"
    assert wizard.hostname.get() == "lightnas01"
    wizard = wizard.toggle_theme()
    root.update()
    assert wizard.theme == "light"
    wizard.username.set("admin")

    # XTest pointer events exercise the real rendered UI, not Python callbacks.
    def click(widget):
        root.update()
        x = widget.winfo_rootx() + widget.winfo_width() // 2
        y = widget.winfo_rooty() + widget.winfo_height() // 2
        assert 0 <= x < root.winfo_screenwidth(), (x, y, "outside screen")
        assert 0 <= y < root.winfo_screenheight(), (x, y, "outside screen")
        subprocess.run(["xdotool", "mousemove", str(x), str(y)], check=True, timeout=5)
        subprocess.run(["xdotool", "click", "1"], check=True, timeout=5)
        for _ in range(10):
            root.update()
            time.sleep(0.03)

    click(wizard.next_btn)
    assert wizard.step == 1, "Next did not leave Welcome"
    wizard.disk.set("/dev/lightnas-TEST-ONLY")
    # Verify the actual RAID modal with fixture inventory. Only the ISO's
    # read-only inventory source is replaced; never invoke the disk installer.
    planner_path = source.parent / "lightnas-install-storage-plan.py"
    planner_spec = importlib.util.spec_from_file_location("raid_smoke_fixture", planner_path)
    planner = importlib.util.module_from_spec(planner_spec)
    planner_spec.loader.exec_module(planner)

    def drive(path, serial, **extra):
        return {"type": "disk", "path": path, "serial": serial, "size": 40 * 1024**3,
                "read_only": False, "removable": False, "system": False, "partitions": [],
                "mounts": [], "holders": [], "signatures": [], **extra}

    def probe():
        return [drive("/dev/lightnas-TEST-ONLY", "system"), drive("/dev/vdb", "mirror-b"),
                drive("/dev/vdc", "mirror-c"), drive("/dev/vdd", "existing-zfs", system=True)]

    make_spec = importlib.util.spec_from_file_location

    def fixture_spec(name, path, *args, **kwargs):
        spec = make_spec(name, path, *args, **kwargs)
        if Path(path) == planner_path:
            load = spec.loader.exec_module

            def load_fixture(loaded):
                load(loaded)
                loaded.probe_data_inventory = probe

            spec.loader.exec_module = load_fixture
        return spec

    def descendants(widget):
        for child in widget.winfo_children():
            yield child
            yield from descendants(child)

    button = next(w for w in descendants(wizard.content)
                  if isinstance(w, tk.Button) and w.cget("text") == "Plan data RAID…")
    importlib.util.spec_from_file_location = fixture_spec
    try:
        click(button)
    finally:
        importlib.util.spec_from_file_location = make_spec
    dialog = next(w for w in root.winfo_children() if isinstance(w, tk.Toplevel))
    disk_list = next(w for w in descendants(dialog) if isinstance(w, tk.Listbox))
    deadline = time.monotonic() + 3
    while disk_list.size() != 2 and time.monotonic() < deadline:
        root.update()
        time.sleep(.03)
    assert disk_list.size() == 2, disk_list.get(0, "end")
    assert all("TEST-ONLY" not in row and "/dev/vdd" not in row for row in disk_list.get(0, "end"))
    save = next(w for w in descendants(dialog)
                if isinstance(w, tk.Button) and w.cget("text") == "Save plan")
    disk_list.focus_force()
    root.update()
    disk_list.event_generate("<Alt-KeyPress-s>")
    root.update()
    assert dialog.winfo_exists() and wizard.data_pool_plan is None, "Shortcut saved an empty plan"
    for i in (0, 1):
        disk_list.selection_set(i)
    disk_list.event_generate("<<ListboxSelect>>")
    root.update()
    assert save.cget("state") == "normal", "Complete RAID proposal did not enable Save"
    disk_list.event_generate("<Alt-KeyPress-s>")
    root.update()
    assert not dialog.winfo_exists(), "Save plan shortcut did not close the RAID dialog"
    assert wizard.step == 1 and not wizard.install_running
    assert wizard.data_pool_plan["profile"] == "raid1"
    assert [d["serial"] for d in wizard.data_pool_plan["drives"]] == ["mirror-b", "mirror-c"]
    assert wizard.pool_status.cget("text") == "RAID 1 · Mirror · 2 data drive(s)"
    click(wizard.next_btn)
    root.update()
    assert wizard.step == 2, "Next did not leave Storage"
    click(wizard.back_btn)
    root.update()
    assert wizard.step == 1, "Back did not return to Storage"
    click(wizard.next_btn)
    click(wizard.next_btn)
    root.update()
    assert wizard.step == 3, "Administrator page not reachable"
    wizard.username.set("admin")
    wizard.password.set("123456")
    wizard.confirm_password.set("123456")
    click(wizard.next_btn)
    root.update()
    assert wizard.step == 4, "Administrator validation blocked valid credentials"
    assert wizard.network_interface.get() == "eth0", "Active management NIC not selected"
    assert wizard.network_mode.get() == "DHCP", "DHCP should be default"
    wizard.network_mode.set("Static IPv4")
    wizard.static_address.set("10.18.0.25/16")
    wizard.static_gateway.set("10.18.0.1")
    wizard.static_dns.set("10.18.0.10")
    click(wizard.next_btn)
    root.update()
    assert wizard.step == 5, "Static IP settings did not advance to Summary"
    assert not wizard.install_running
    assert any(w.cget("text") == "RAID 1 · Mirror · 2 data drive(s)" for w in descendants(wizard.content)
               if isinstance(w, tk.Label)), "Selected RAID proposal did not reach summary"
    assert wizard.footer.winfo_rooty() + wizard.footer.winfo_height() <= root.winfo_screenheight()
    warning = next(child for child in wizard.content.winfo_children()[-1].winfo_children()
                   if isinstance(child, tk.Label) and child.cget("text").startswith("WARNING:"))
    assert warning.winfo_ismapped(), "Disk erasure warning must remain visible above the footer"
    assert warning.winfo_rooty() + warning.winfo_height() <= wizard.footer.winfo_rooty()
    # A single explicit OK on the destructive warning should start installation.
    # Replace the actual disk installer with a spy: no disk writes are possible.
    captured = []
    original_confirm = module.messagebox.askyesno
    module.messagebox.askyesno = lambda *a, **kw: True
    wizard.run_install = lambda token: captured.append(token)
    try:
        click(wizard.next_btn)
    finally:
        module.messagebox.askyesno = original_confirm
    assert captured == ["CONFIRM_ERASE:/dev/lightnas-TEST-ONLY"], captured
    assert wizard.step == 6, "Confirmation should open installation progress"
    # Real widgets, simulated installer events only. The destructive subprocess
    # remains replaced by the spy above; no disk can be opened here.
    root.update()
    children = wizard.content.winfo_children()
    assert len(children) == 2, "Only the logo and progress panel should be on the install page"
    assert children[0].cget("image"), "The install header must be the real logo only"
    assert not wizard.sidebar.winfo_ismapped(), "No sidebar on the install page"
    assert wizard.progress_bar.winfo_ismapped() and int(wizard.progress_bar["value"]) == 0
    assert children[0].winfo_rooty() < wizard.progress_bar.winfo_rooty()
    # Enter the production graphical transition without starting its worker.
    class NoDiskThread:
        def __init__(self, *, target, daemon):
            assert callable(target) and daemon

        def start(self):
            pass

    original_thread = module.threading.Thread
    module.threading.Thread = NoDiskThread
    try:
        module.Wizard.run_install(wizard, captured[0])
    finally:
        module.threading.Thread = original_thread
    root.update()
    assert [w for w in root.winfo_children() if w.winfo_ismapped()] == [wizard.active_bar]
    assert not wizard.sidebar.winfo_ismapped() and not wizard.footer.winfo_ismapped()
    assert not wizard.log.winfo_ismapped()
    assert not children[0].winfo_ismapped(), "Active install must not show the logo"
    assert "0%" in wizard.active_bar.itemcget("stage", "text")
    wizard.show_help()
    wizard.cancel()
    assert wizard.install_running and root.winfo_exists()
    wizard.events.put(("line", "LIGHTNAS_STAGE:1:Preparing the selected disk..."))
    wizard.events.put(("line", "LIGHTNAS_STAGE:3:Copying LightNAS system files..."))
    wizard.events.put(("line", "LIGHTNAS_STAGE:2:Stale stage"))
    wizard.poll()
    assert wizard.progress_count.cget("text") == "Stage 3 of 5"
    assert int(wizard.progress_bar["value"]) == 2
    assert wizard.active_bar.itemcget("stage", "text") == "Copying LightNAS system files...  ·  40%"
    wizard.events.put(("done", 1))
    wizard.poll()
    root.update()
    assert wizard.active_bar is None and wizard.log.winfo_ismapped()
    assert wizard.progress_count.cget("text") == "Stopped"
    assert int(wizard.progress_bar["value"]) == 2
    assert "failed" in wizard.progress_label.cget("text").lower()
    wizard.events.put(("line", "LIGHTNAS_STAGE:5:Installing the bootloader and finalizing..."))
    wizard.poll()
    assert int(wizard.progress_bar["value"]) == 4, "Final stage is not completion"
    original_info = module.messagebox.showinfo
    module.messagebox.showinfo = lambda *a, **kw: None
    try:
        wizard.events.put(("done", 0))
        wizard.poll()
    finally:
        module.messagebox.showinfo = original_info
    assert wizard.progress_count.cget("text") == "Complete"
    assert int(wizard.progress_bar["value"]) == 5
    print("LightNAS GUI smoke PASS: only active stage bar visible, and success/failure restored")
finally:
    root.destroy()

#!/usr/bin/env python3
"""Branded, keyboard-accessible LightNAS ISO installation wizard.

No target disk is preselected. The destructive install is delegated to the
existing native installer after two separate operator confirmations.
"""
import json
import ipaddress
import importlib.util
import os
from pathlib import Path
import queue
import re
import subprocess
import tempfile
import threading
import tkinter as tk
from tkinter import ttk, messagebox

HERE = os.path.dirname(os.path.abspath(__file__))
STEPS = ("Welcome", "Storage", "Locale", "Administrator", "Network", "Summary", "Install")
BG, PANEL, PANEL2 = "#07131c", "#10252b", "#172b33"
ACCENT_FG, ACCENT_ACTIVE_FG = "#061b12", "#061b12"
GREEN, LIGHT, MUTED, BORDER, WARNING = "#83f36b", "#f5f9fc", "#aec0c8", "#31565a", "#ffb46d"

def record_gui_outcome(outcome):
    """Save only the lifecycle phase to the private live-session directory."""
    path = os.environ.get("LIGHTNAS_GUI_SESSION_STATE")
    if not path:
        return
    fd, staged = tempfile.mkstemp(prefix=".outcome-", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="ascii") as file:
            file.write(outcome + "\n")
        os.replace(staged, path)
    finally:
        if os.path.exists(staged):
            os.unlink(staged)



def record_gui_page(page):
    # Evidence is an allowlisted label only, never a form value.
    path = os.environ.get("LIGHTNAS_GUI_SESSION_STATE")
    if not path or page not in STEPS:
        return
    try:
        Path(path).with_name("page").write_text(page + "\n", encoding="ascii")
    except OSError:
        pass


def set_theme(theme):
    """Set shared Tk color tokens before constructing the current wizard."""
    global BG, PANEL, PANEL2, GREEN, LIGHT, MUTED, BORDER, WARNING, ACCENT_FG
    if theme == "light":
        ACCENT_FG = "#ffffff"
        BG, PANEL, PANEL2 = "#f4f8f6", "#ffffff", "#e7f0ec"
        GREEN, LIGHT, MUTED, BORDER, WARNING = "#16834b", "#142c30", "#45606a", "#b7d0c6", "#8e3c13"
    else:
        ACCENT_FG = "#061b12"
        BG, PANEL, PANEL2 = "#07131c", "#10252b", "#172b33"
        GREEN, LIGHT, MUTED, BORDER, WARNING = "#83f36b", "#f5f9fc", "#aec0c8", "#31565a", "#ffb46d"



def command(*args):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=12).stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def available_disks():
    try:
        devices = json.loads(command("lsblk", "-J", "-b", "-o",
                                      "NAME,PATH,SIZE,MODEL,TYPE,RO,RM,MOUNTPOINTS")).get("blockdevices", [])
    except (ValueError, AttributeError):
        return []
    return [d for d in devices if d.get("type") == "disk" and
            not d.get("ro") and not d.get("rm") and int(d.get("size") or 0) >= 37580963840]


def fit_installer_to_display(root):
    # The live ISO starts Tk directly under Xorg, without a window manager
    # to honor a maximize request. Fill the detected screen explicitly.
    width, height = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f"{width}x{height}+0+0")
    root.minsize(min(760, width), min(540, height))


INSTALL_STAGES = 5


def display_install_log_line(line):
    """Keep stage/error output in the wizard; retain copy details on disk."""
    # The native installer prints one line per file. Feeding every line to
    # Tk can drown out the stage/completion event on low-memory machines.
    return not line.startswith("Copying ") or line.startswith("Copying LightNAS system")


class Wizard:
    def __init__(self, root, theme="light", initial=None):
        set_theme(theme)
        self.theme = theme
        self.root = root
        root.title("LightNAS ISO Installer")
        fit_installer_to_display(root)
        # Native VirtualBox GTK/Tk pointer scaling does not agree when Tk
        # inherits display DPI from a higher-resolution Windows host.
        root.tk.call("tk", "scaling", 1.0)
        root.configure(bg=BG)
        self.step = 0
        self.mode = tk.StringVar(value="Install LightNAS")
        self.disk = tk.StringVar(value="")
        self.hostname = tk.StringVar(value="lightnas")
        self.fqdn = tk.StringVar(value="")
        self.username = tk.StringVar(value="admin")
        self.email = tk.StringVar(value="")
        self.password = tk.StringVar(value="")
        self.confirm_password = tk.StringVar(value="")
        self.timezone = tk.StringVar(value="Etc/UTC")
        self.language = tk.StringVar(value="English (US)")
        self.keyboard = tk.StringVar(value="US")
        self.network_mode = tk.StringVar(value="DHCP")
        self.network_interface = tk.StringVar(value="")
        self.static_address = tk.StringVar(value="")
        self.static_gateway = tk.StringVar(value="")
        self.static_dns = tk.StringVar(value="")
        self.network_info = self.detect_network()
        self.network_choices = [item["name"] for item in self.network_info]
        if self.network_choices:
            preferred = sorted(self.network_info, key=lambda i:
                               (not bool(i.get("gateway")), not bool(i.get("addresses")),
                                i.get("type") != "ethernet"))[0]
            self.network_interface.set(preferred["name"])
            self.load_network_defaults()
        self.events = queue.Queue()
        self.install_running = False
        self.install_done = False
        self.install_stage = 0
        self.data_pool_plan = None
        root.protocol("WM_DELETE_WINDOW", self.cancel)
        self.disks = available_disks()
        if initial:
            for key, value in initial.items():
                if key == "step":
                    self.step = value
                elif key == "data_pool_plan":
                    self.data_pool_plan = value
                else:
                    field = getattr(self, key, None)
                    if isinstance(field, tk.StringVar):
                        field.set(value)
        style = ttk.Style(root)
        if "clam" in style.theme_names():
            style.theme_use("clam")
        style.configure("Light.TCombobox", fieldbackground=PANEL2, background=PANEL2,
                        foreground="#111e23", padding=8)
        shell = self.shell = tk.Frame(root, bg=BG)
        self.active_bar = None
        shell.pack(fill="both", expand=True)
        self.sidebar = tk.Frame(shell, width=200, bg=PANEL2, padx=12, pady=16)
        self.sidebar.pack(side="left", fill="y")
        self.sidebar.pack_propagate(False)
        self.main = tk.Frame(shell, bg=BG, padx=20, pady=16)
        self.main.pack(side="left", fill="both", expand=True)
        self.logo_image = None
        self.logo_path = os.path.join(os.path.dirname(HERE), "public", "assets", "lightnas-logo.png")
        self.render_logo(self.sidebar, max_width=175, max_height=65)
        # Keep a text fallback for inaccessible/corrupt assets.
        if self.logo_image is None:
            tk.Label(self.sidebar, text="LightNAS", fg=LIGHT, bg=PANEL2,
                     font=("DejaVu Sans", 23, "bold")).pack(anchor="w", pady=(0, 22))
        self.theme_button = self.button(self.sidebar,
                                        "☀  Light mode" if theme == "dark" else "☾  Dark mode",
                                        self.toggle_theme)
        self.theme_button.pack(side="bottom", fill="x", pady=(12, 0))
        self.sidebar_steps = tk.Frame(self.sidebar, bg=PANEL2)
        self.sidebar_steps.pack(fill="x")
        self.content = tk.Frame(self.main, bg=BG)
        self.footer = tk.Frame(self.main, bg=BG, pady=14)
        # Reserve the action row before packing content so long forms cannot
        # push Back, Cancel, or Install outside a small boot display.
        self.footer.pack(side="bottom", fill="x")
        self.content.pack(fill="both", expand=True)
        tk.Label(self.footer, text="LightNAS ISO Installer  •  F1 Help  •  Alt+N Next",
                 bg=BG, fg=MUTED, font=("DejaVu Sans", 9)).pack(side="left")
        self.next_btn = self.button(self.footer, "Next  →", self.next, accent=True)
        self.next_btn.pack(side="right", padx=(12, 0))
        self.button(self.footer, "Cancel", self.cancel).pack(side="right")
        self.back_btn = self.button(self.footer, "←  Back", self.back)
        self.back_btn.pack(side="right", padx=(0, 10))
        # Hardware-independent keyboard navigation: usable even when VirtualBox
        # does not capture the mouse or provides no absolute pointing device.
        root.bind_all("<Alt-n>", lambda _event: self.next())
        root.bind_all("<Alt-b>", lambda _event: self.back())
        root.bind_all("<Escape>", lambda _event: self.cancel())
        root.bind_all("<F1>", lambda _event: self.show_help())
        root.after(1000, self.capture_input_diagnostics)
        self.render()
        self.next_btn.focus_set()

    @staticmethod
    def detect_network():
        """Read the same interface inventory used by LightNAS Network Setup."""
        path = os.path.join(HERE, "lightnas-network-setup.py")
        try:
            output = subprocess.run(
                ["python3", path, "--json", "--no-wifi-scan"], text=True,
                capture_output=True, check=True, timeout=30)
            data = json.loads(output.stdout)
            return [item for item in data.get("interfaces", [])
                    if item.get("type") == "ethernet" and item.get("name")]
        except (OSError, ValueError, subprocess.SubprocessError):
            return []

    def load_network_defaults(self):
        nic = next((item for item in self.network_info
                    if item["name"] == self.network_interface.get()), None)
        if nic:
            self.static_address.set((nic.get("addresses") or [""])[0])
            self.static_gateway.set(nic.get("gateway") or "")
            self.static_dns.set(", ".join(nic.get("dns") or []))

    def network_payload(self):
        nic = next((item for item in self.network_info
                    if item["name"] == self.network_interface.get()), None)
        return {
            "mode": "static" if self.network_mode.get() == "Static IPv4" else "dhcp",
            "interface": self.network_interface.get(),
            "mac": (nic or {}).get("mac") or "",
            "address": self.static_address.get().strip(),
            "gateway": self.static_gateway.get().strip(),
            "dns": [x.strip() for x in self.static_dns.get().replace(",", " ").split()
                    if x.strip()]
        }

    def toggle_theme(self):
        if self.install_running:
            return
        keys = ("mode", "disk", "hostname", "fqdn", "username", "email",
                "password", "confirm_password", "timezone", "language",
                "keyboard", "network_mode", "network_interface",
                "static_address", "static_gateway", "static_dns")
        initial = {key: getattr(self, key).get() for key in keys}
        initial["step"] = self.step
        initial["data_pool_plan"] = self.data_pool_plan
        for widget in self.root.winfo_children():
            widget.destroy()
        return Wizard(self.root, theme="light" if self.theme == "dark" else "dark",
                      initial=initial)

    def render_logo(self, parent, max_width=180, max_height=72, anchor="w"):
        """Load the real branded asset from the ISO, without Pillow/network."""
        try:
            if not os.path.isfile(self.logo_path):
                raise FileNotFoundError(self.logo_path)
            picture = tk.PhotoImage(file=self.logo_path)
            factor = max(1, (picture.width() + max_width - 1) // max_width,
                         (picture.height() + max_height - 1) // max_height)
            if factor > 1:
                picture = picture.subsample(factor, factor)
            self.logo_image = picture
            label = tk.Label(parent, image=picture, bg=parent.cget("bg"), borderwidth=0)
            label.image = picture
            label.pack(anchor=anchor, pady=(0, 24))
        except (tk.TclError, OSError) as exc:
            self.logo_error = str(exc)
            self.logo_image = None

    def capture_input_diagnostics(self):
        """Keep visible troubleshooting evidence for VirtualBox pointer failures."""
        try:
            details = command("xinput", "--list", "--short")
            with open("/run/lightnas-installer-input.log", "w", encoding="utf-8") as log:
                log.write(details or "xinput unavailable or X display has no input devices\n")
        except OSError:
            pass

    def show_help(self):
        if self.install_running:
            return
        messagebox.showinfo("LightNAS installer keyboard controls",
                            "Tab / Shift+Tab: move between controls\\n"
                            "Space / Enter: activate the focused control\\n"
                            "Alt+N: Next     Alt+B: Back\\n"
                            "Esc: Cancel     F1: Help", parent=self.root)

    @staticmethod
    def button(parent, text, action, accent=False):
        return tk.Button(parent, text=text, command=action, padx=19, pady=10,
                         bd=0, cursor="hand2", font=("DejaVu Sans", 11, "bold"),
                         bg=GREEN if accent else PANEL2,
                         fg=ACCENT_FG if accent else LIGHT,
                         activeforeground=ACCENT_ACTIVE_FG if accent else LIGHT,
                         activebackground="#b2ff91" if accent else BORDER)

    @staticmethod
    def label(parent, text, size=11, bold=False, color=None, **kwargs):
        # Resolve the default after set_theme(), not when Python imports this method.
        return tk.Label(parent, text=text, bg=parent.cget("bg"), fg=LIGHT if color is None else color,
                        font=("DejaVu Sans", size, "bold" if bold else "normal"), **kwargs)

    def title(self, name, hint):
        self.label(self.content, name, 23, True).pack(anchor="w", pady=(0, 3))
        self.label(self.content, hint, 11, color=MUTED).pack(anchor="w", pady=(0, 16))

    def panel(self):
        frame = tk.Frame(self.content, bg=PANEL, padx=18, pady=12,
                         highlightbackground=BORDER, highlightthickness=1)
        frame.pack(fill="both", expand=True, pady=(0, 12))
        return frame

    def entry(self, parent, name, variable, secret=False):
        self.label(parent, name, 11, True).pack(anchor="w", pady=(12, 4))
        widget = tk.Entry(parent, textvariable=variable, show="•" if secret else "",
                          font=("DejaVu Sans", 12), bg=PANEL2, fg=LIGHT,
                          insertbackground=GREEN, relief="flat", highlightthickness=1,
                          highlightbackground=BORDER, highlightcolor=GREEN)
        widget.pack(fill="x", ipady=10)
        return widget

    def compact_entry(self, parent, name, variable, secret=False):
        row = tk.Frame(parent, bg=PANEL, pady=3)
        row.pack(fill="x")
        tk.Label(row, text=name, bg=PANEL, fg=LIGHT,
                 width=23, anchor="w", font=("DejaVu Sans", 10)).pack(side="left")
        field = tk.Entry(row, textvariable=variable, show="•" if secret else "", bg=PANEL2, fg=LIGHT,
                         insertbackground=GREEN, relief="flat",
                         font=("DejaVu Sans", 11),
                         highlightbackground=BORDER, highlightthickness=1)
        field.pack(side="left", fill="x", expand=True, ipady=5)
        return field

    def selection(self, parent, name, variable, values):
        self.label(parent, name, 11, True).pack(anchor="w", pady=(12, 4))
        widget = ttk.Combobox(parent, textvariable=variable, values=values,
                              state="readonly", style="Light.TCombobox",
                              font=("DejaVu Sans", 12))
        widget.pack(fill="x", ipady=6)
        return widget

    def render(self):
        if self.step == 6:
            self.sidebar.pack_forget()
        elif not self.sidebar.winfo_manager():
            self.sidebar.pack(side="left", fill="y", before=self.main)
        for child in self.sidebar_steps.winfo_children():
            child.destroy()
        for child in self.content.winfo_children():
            child.destroy()
        for i, name in enumerate(STEPS):
            active = i == self.step
            mark = "✓" if i < self.step else str(i + 1)
            bg = ("#d5f0e0" if self.theme == "light" else "#0e5a37") if active else PANEL2
            fg = GREEN if i < self.step else LIGHT if active else MUTED
            tk.Label(self.sidebar_steps, text=f"  {mark}     {name}", bg=bg,
                     fg=fg, anchor="w", padx=9, pady=9,
                     font=("DejaVu Sans", 12, "bold" if active else "normal")
                     ).pack(fill="x", pady=2)
        self.back_btn.configure(state="disabled" if self.step == 0 or self.install_running else "normal")
        self.theme_button.configure(state="disabled" if self.install_running else "normal")
        self.next_btn.configure(text="Install  →" if self.step == 5 else
                                "Finish" if self.step == 6 and self.install_done else
                                "Next  →", state="disabled" if self.install_running else "normal")
        getattr(self, "page_" + str(self.step))()
        record_gui_page(STEPS[self.step])

    def page_0(self):
        self.title("Welcome to LightNAS Installer", "Set up your LightNAS appliance in a few guided steps.")
        frame = self.panel()
        self.label(frame, "LightNAS", 24, True, color=GREEN).pack(anchor="w", pady=(8, 8))
        self.label(frame, "Your private cloud for storage, media, applications, and virtual machines.",
                   14, color=LIGHT, wraplength=650, justify="left").pack(anchor="w", pady=(0, 28))
        for value, description in [
            ("Install LightNAS", "Install a complete appliance to a selected disk."),
            ("Advanced Installation", "Custom disk layouts and filesystems are not yet available in this ISO."),
            ("Rescue Environment", "Exit to the live recovery shell and diagnostic tools.")
        ]:
            row = tk.Frame(frame, bg=PANEL, pady=5)
            row.pack(fill="x")
            tk.Radiobutton(
                row, text=f"  {value}  —  {description}", variable=self.mode,
                value=value, indicatoron=False, anchor="w", justify="left",
                bg=PANEL2, fg=LIGHT,
                selectcolor="#c7ecd7" if self.theme == "light" else "#125b3c",
                activebackground="#d4f5e2" if self.theme == "light" else "#145d41",
                activeforeground=LIGHT,
                bd=0, highlightthickness=1, highlightbackground=BORDER,
                font=("DejaVu Sans", 11), padx=10, pady=11,
                cursor="hand2", wraplength=560,
                disabledforeground=MUTED,
                state="normal" if value != "Advanced Installation" else "disabled"
            ).pack(fill="x")

    def page_1(self):
        self.title("Storage Configuration", "Select the installation disk. No disk is preselected.")
        frame = self.panel()
        self.label(frame, "Available installation drives", 17, True).pack(anchor="w", pady=(0, 10))
        if not self.disks:
            self.label(frame, "No writable non-removable disk of at least 35 GiB was detected.",
                       color=WARNING).pack(anchor="w")
        for device in self.disks:
            path = device.get("path") or "/dev/" + device["name"]
            size = int(device.get("size") or 0) / 10**9
            tk.Radiobutton(frame, text=f"{path}      {size:.1f} GB      {device.get('model') or 'Disk'}",
                           variable=self.disk, value=path, fg=LIGHT, bg=PANEL,
                           selectcolor=PANEL2, activebackground=PANEL,
                           activeforeground=GREEN, font=("DejaVu Sans", 12),
                           anchor="w", pady=10).pack(fill="x")
        self.label(frame, "Filesystem: ext4 (current native installer)", 12, True,
                   color=GREEN).pack(anchor="w", pady=(22, 7))
        self.label(frame, "Use a separate drive for LightNAS. Only the chosen boot drive is erased here.",
                   color=MUTED, wraplength=650, justify="left").pack(anchor="w")
        pool = tk.Frame(frame, bg=PANEL)
        pool.pack(anchor="w", pady=(10, 0))
        self.button(pool, "Plan data RAID…", self.open_data_pool_plan).pack(side="left")
        self.pool_status = self.label(pool, self.pool_plan_label(), color=MUTED)
        self.pool_status.pack(side="left", padx=9)

    def pool_plan_label(self):
        plan = self.data_pool_plan
        if not plan or plan["boot_path"] != self.disk.get():
            return "Optional · configure later"
        return f'{plan["layout"]} · {len(plan["drives"])} data drive(s)'

    def open_data_pool_plan(self):
        boot = self.disk.get()
        if not boot:
            messagebox.showinfo("Data RAID", "Choose the separate LightNAS boot drive first.")
            return
        spec = importlib.util.spec_from_file_location(
            "lightnas_install_storage_plan", os.path.join(HERE, "lightnas-install-storage-plan.py"))
        planner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(planner)
        inventory, eligible = [], []
        results = queue.Queue()
        dialog = tk.Toplevel(self.root)
        dialog.title("Plan data RAID")
        dialog.transient(self.root)
        dialog.configure(bg=PANEL, padx=17, pady=13)
        dialog.grab_set()
        # The installer's global navigation bindings must not advance its
        # underlying page while the modal owns keyboard focus.
        for sequence in ("<Alt-n>", "<Alt-b>", "<F1>"):
            dialog.bind(sequence, lambda _: "break")
        dialog.bind("<Escape>", lambda _: (dialog.destroy(), "break")[1])
        self.label(dialog, "Choose blank data drives", 17, True).pack(anchor="w")
        self.label(dialog, f"{boot} is protected. Nothing here formats a data drive.",
                   color=MUTED).pack(anchor="w", pady=(4, 8))
        drives = tk.Listbox(dialog, selectmode="multiple", exportselection=False,
                            width=55, height=6)
        drives.pack(fill="x")
        select = tk.StringVar(value="")
        modes = ttk.Combobox(dialog, textvariable=select, state="readonly", width=48)
        modes.pack(fill="x", pady=(8, 4))
        review = self.label(dialog, "Checking which data drives are blank…", wraplength=485,
                            justify="left", color=MUTED)
        review.pack(anchor="w", pady=(2, 6))
        actions = tk.Frame(dialog, bg=PANEL)
        actions.pack(fill="x")
        chosen = None

        def refresh(_event=None):
            nonlocal chosen
            chosen = None
            paths = [eligible[i]["path"] for i in drives.curselection()]
            profiles = planner.layouts_for(len(paths))
            names = {planner.PROFILES[key][0]: key for key in profiles}
            modes.configure(values=list(names))
            if not profiles:
                select.set("")
                review.configure(text="Select eligible blank drives, or configure storage after setup."
                                      if eligible else "No eligible blank data drives detected. You can still install LightNAS.")
            else:
                if select.get() not in names:
                    select.set(next(iter(names)))
                chosen = planner.plan_pool(inventory, boot, paths, names[select.get()])
                capacity = chosen["capacity_estimate_bytes"] / 1024**3
                review.configure(text=f'Btrfs · about {capacity:.1f} GiB before overhead. {chosen["protection"]}. '
                                      f'Recommended: {planner.PROFILES[chosen["recommendation"]][0]}.')
            use.configure(state="normal" if chosen else "disabled")

        def finish(keep):
            if keep and not chosen:
                return
            self.data_pool_plan = {**chosen, "boot_path": boot} if keep and chosen else None
            self.pool_status.configure(text=self.pool_plan_label())
            dialog.destroy()

        use = self.button(actions, "Save plan", lambda: finish(True), accent=True)
        use.configure(state="disabled", underline=0)
        use.pack(side="right")
        dialog.bind("<Alt-s>", lambda _: (finish(True), "break")[1])
        self.button(actions, "Configure later", lambda: finish(False)).pack(side="left")
        drives.bind("<<ListboxSelect>>", refresh)
        modes.bind("<<ComboboxSelected>>", refresh)
        initial = self.data_pool_plan if self.data_pool_plan and self.data_pool_plan["boot_path"] == boot else None
        def load_inventory():
            results.put(planner.probe_data_inventory())

        def show_inventory():
            if not dialog.winfo_exists():
                return
            try:
                inventory[:] = results.get_nowait()
            except queue.Empty:
                dialog.after(100, show_inventory)
                return
            eligible[:] = planner.eligible_data_drives(inventory, boot)
            for drive in eligible:
                drives.insert("end", f'{drive["path"]}  ·  {drive["size"] / 1024**3:.1f} GiB')
            if initial:
                selected_paths = {d["path"] for d in initial["drives"]}
                for i, drive in enumerate(eligible):
                    if drive["path"] in selected_paths:
                        drives.selection_set(i)
                select.set(initial["layout"])
            refresh()

        threading.Thread(target=load_inventory, daemon=True).start()
        dialog.after(100, show_inventory)

    def page_2(self):
        self.title("Regional Settings", "Choose your language, timezone, and keyboard preferences.")
        frame = self.panel()
        self.selection(frame, "Language", self.language, ["English (US)"])
        self.selection(frame, "Timezone", self.timezone,
                       ["Etc/UTC", "America/New_York", "America/Chicago",
                        "America/Denver", "America/Los_Angeles", "Europe/London",
                        "Europe/Berlin", "Asia/Tokyo"])
        self.selection(frame, "Keyboard layout", self.keyboard, ["US"])
        self.label(frame, "Additional keyboard and language layouts will be available in a future installer build.",
                   color=MUTED, wraplength=650).pack(anchor="w", pady=24)

    def page_3(self):
        self.title("Administrator Account", "Create the local Linux administrator for the appliance console.")
        frame = self.panel()
        self.compact_entry(frame, "Administrator username", self.username)
        self.compact_entry(frame, "Hostname", self.hostname)
        self.compact_entry(frame, "Password (6 minimum)", self.password, True)
        self.compact_entry(frame, "Confirm password", self.confirm_password, True)
        self.compact_entry(frame, "Email (optional)", self.email)
        self.label(frame, "The console account is separate from LightNAS web authentication. "
                   "Use a stronger password for production.",
                   color=MUTED, wraplength=650).pack(anchor="w", pady=8)

    def page_4(self):
        self.title("Network Configuration", "Detected automatically. DHCP is selected by default.")
        outer = self.panel()
        # A scrollable form keeps static IPv4 fields accessible even when
        # VirtualBox initially boots at 800x600.
        canvas = tk.Canvas(outer, bg=PANEL, highlightthickness=0, borderwidth=0)
        scroll = ttk.Scrollbar(outer, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)
        frame = tk.Frame(canvas, bg=PANEL)
        window = canvas.create_window((0, 0), anchor="nw", window=frame)
        frame.bind("<Configure>", lambda _e: canvas.configure(scrollregion=canvas.bbox("all")))
        canvas.bind("<Configure>", lambda e: canvas.itemconfigure(window, width=e.width))
        def scroll_wheel(event):
            if canvas.winfo_exists() and self.step == 4:
                delta = -1 if event.delta > 0 else 1
                canvas.yview_scroll(delta, "units")
        canvas.bind_all("<MouseWheel>", scroll_wheel)
        self.compact_entry(frame, "FQDN (optional)", self.fqdn)
        if self.network_choices:
            self.selection(frame, "Management network adapter",
                           self.network_interface, self.network_choices).bind(
                               "<<ComboboxSelected>>",
                               lambda _event: self.refresh_network_fields())
            selected = next((n for n in self.network_info
                             if n["name"] == self.network_interface.get()), None)
            if selected:
                self.label(frame,
                           f"Detected: {selected['name']} ({selected['type']})  "
                           f"IP: {', '.join(selected.get('addresses') or []) or 'DHCP pending'}",
                           color=GREEN).pack(anchor="w", pady=5)
        else:
            self.label(frame, "No Ethernet adapter detected. Check NIC drivers or use Wi-Fi setup.",
                       color=WARNING).pack(anchor="w", pady=5)
        self.selection(frame, "IPv4 assignment", self.network_mode,
                       ["DHCP", "Static IPv4"]).bind(
                           "<<ComboboxSelected>>", lambda _event: self.toggle_static())
        self.static_frame = tk.Frame(frame, bg=PANEL)
        self.static_frame.pack(fill="x", pady=(2, 0))
        self.compact_entry(self.static_frame, "IP / prefix (192.168.1.10/24)", self.static_address)
        self.compact_entry(self.static_frame, "Default gateway", self.static_gateway)
        self.compact_entry(self.static_frame, "DNS servers (comma separated)", self.static_dns)
        self.toggle_static()
        self.label(frame, "Settings will be saved to the installed appliance. "
                   "The installer does not disrupt your live network.",
                   color=MUTED, wraplength=690, justify="left").pack(anchor="w", pady=8)

    def refresh_network_fields(self):
        self.load_network_defaults()
        self.render()

    def toggle_static(self):
        if self.network_mode.get() == "Static IPv4":
            self.static_frame.pack(fill="x", pady=(2, 0))
        else:
            self.static_frame.pack_forget()

    def page_5(self):
        self.title("Installation Summary", "Review these settings before installation.")
        frame = self.panel()
        values = [
            ("Target disk", self.disk.get() or "Not selected"),
            ("Filesystem", "ext4"),
            ("Data RAID plan", self.pool_plan_label()),
            ("Timezone", self.timezone.get()),
            ("Administrator", self.username.get()),
            ("Hostname", self.hostname.get()),
            ("FQDN", self.fqdn.get() or "Not set"),
            ("Network", self.network_mode.get() + " • " +
             (self.network_interface.get() or "not detected")),
            ("IPv4 address", self.static_address.get() if
             self.network_mode.get() == "Static IPv4" else "Automatic (DHCP)"),
            ("Gateway", self.static_gateway.get() if
             self.network_mode.get() == "Static IPv4" else "Automatic"),
            ("DNS", self.static_dns.get() if
             self.network_mode.get() == "Static IPv4" else "Automatic"),
            ("Web management", "HTTPS :3080")
        ]
        compact = self.root.winfo_screenheight() < 720
        for name, value in values:
            line = tk.Frame(frame, bg=PANEL)
            line.pack(fill="x", pady=3 if compact else 7)
            self.label(line, name, 11, True, color=MUTED).pack(side="left")
            self.label(line, value, 11, color=LIGHT).pack(side="right")
        self.label(frame, "WARNING: The selected installation disk will be permanently erased.",
                   12, True, color=WARNING).pack(anchor="w", pady=10 if compact else 25)

    def page_6(self):
        self.render_logo(self.content, max_width=220, max_height=80, anchor="center")
        if self.logo_image is None:
            self.label(self.content, "LightNAS", 23, True).pack(pady=(0, 24))
        frame = self.panel()
        self.progress_label = self.label(frame, "Preparing installation...", 15, True, color=GREEN)
        self.progress_label.pack(anchor="w", pady=(0, 4))
        self.progress_count = self.label(frame, "Preparing", 10, color=MUTED)
        self.progress_count.pack(anchor="w", pady=(0, 6))
        style = ttk.Style(self.root)
        style.configure("Install.Horizontal.TProgressbar", background=GREEN,
                        troughcolor=PANEL2, bordercolor=BORDER, thickness=14)
        self.progress_bar = ttk.Progressbar(frame, orient="horizontal", mode="determinate",
                                           maximum=INSTALL_STAGES, style="Install.Horizontal.TProgressbar")
        self.progress_bar.pack(fill="x", pady=(0, 16))
        self.log = tk.Text(frame, bg=PANEL2, fg=LIGHT, insertbackground=GREEN,
                           font=("DejaVu Sans Mono", 10), relief="flat", state="disabled")
        self.log.pack(fill="both", expand=True)
        if self.install_done:
            self.progress_label.configure(text="Installation complete. Remove the ISO and reboot.")
        elif self.install_running:
            self.progress_label.configure(text="Installing LightNAS — see live progress below.")
        else:
            self.progress_label.configure(text="Ready to install.")

    def open_network(self):
        path = os.path.join(HERE, "lightnas-network-gui.py")
        if os.path.isfile(path):
            try:
                subprocess.Popen(["python3", path], close_fds=True)
            except OSError as exc:
                messagebox.showerror("LightNAS", f"Could not open Network Setup: {exc}")
        else:
            messagebox.showerror("LightNAS", "Network setup is unavailable.")

    def validate(self):
        if self.step == 0 and self.mode.get() == "Rescue Environment":
            if messagebox.askyesno("LightNAS rescue", "Exit to the live recovery console?"):
                record_gui_outcome("rescue")
                self.root.destroy()
            return False
        if self.step == 1 and not self.disk.get():
            messagebox.showerror("LightNAS", "Select an installation disk.")
            return False
        if self.step == 3:
            if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", self.hostname.get()):
                messagebox.showerror("LightNAS", "Enter a valid hostname.")
                return False
            if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,30}", self.username.get()):
                messagebox.showerror("LightNAS", "Invalid administrator username.")
                return False
            if len(self.password.get()) < 6 or self.password.get() != self.confirm_password.get() or "\n" in self.password.get() or ":" in self.password.get():
                messagebox.showerror("LightNAS", "Passwords must match, have at least 6 characters, and contain no colon or newline.")
                return False
        if self.step == 4:
            if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", self.hostname.get()):
                messagebox.showerror("LightNAS", "Enter a valid hostname.")
                return False
            if self.fqdn.get() and (len(self.fqdn.get()) > 253 or
                                    not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                                            for part in self.fqdn.get().split("."))):
                messagebox.showerror("LightNAS", "Enter a valid FQDN.")
                return False
            selected = self.network_interface.get()
            if not selected or selected not in self.network_choices:
                messagebox.showerror("LightNAS", "Select a detected Ethernet adapter. "
                                     "For Wi-Fi-only devices, use the network setup tool.")
                return False
            if self.network_mode.get() == "Static IPv4":
                try:
                    address = ipaddress.IPv4Interface(self.static_address.get().strip())
                    gateway = ipaddress.IPv4Address(self.static_gateway.get().strip())
                    servers = self.network_payload()["dns"]
                    if gateway not in address.network or gateway == address.ip or not servers:
                        raise ValueError("Gateway must be inside the subnet and DNS is required")
                    for server in servers:
                        ipaddress.IPv4Address(server)
                except ValueError as exc:
                    messagebox.showerror("Invalid static network configuration", str(exc))
                    return False
        return True

    def next(self):
        if self.install_running:
            return
        if self.step == 6:
            if self.install_done:
                self.root.destroy()
            return
        if not self.validate():
            return
        if self.step == 5:
            disk = self.disk.get()
            if not messagebox.askyesno("Erase selected disk?", f"ALL partitions and data on {disk} will be destroyed. Continue?"):
                return
            try:
                record_gui_outcome("started")
            except OSError:
                messagebox.showerror("LightNAS", "Could not record the installer state. No disk changes were started.")
                return
            # One deliberate confirmation is sufficient. The native installer
            # still validates the selected whole disk and refuses boot media.
            self.step = 6
            self.render()
            self.run_install(f"CONFIRM_ERASE:{disk}")
            return
        self.step += 1
        self.render()

    def back(self):
        if self.step > 0 and not self.install_running:
            self.step -= 1
            self.render()

    def reboot(self):
        if not self.install_done:
            return
        if messagebox.askyesno("Reboot LightNAS", "Have you removed the installation ISO or USB media? Reboot now?"):
            subprocess.Popen(["systemctl", "reboot"], close_fds=True)

    def cancel(self):
        if self.install_running:
            return
        if self.step < 6:
            record_gui_outcome("cancelled")
        self.root.destroy()

    def run_install(self, confirmation):
        # Read Tk variables on the UI thread before the install worker starts.
        config_snapshot = self.network_payload()
        admin_snapshot = self.username.get()
        password_snapshot = self.password.get()
        hostname_snapshot = self.hostname.get()
        fqdn_snapshot = self.fqdn.get()
        timezone_snapshot = self.timezone.get()
        target_snapshot = self.disk.get()
        plan = self.data_pool_plan
        plan_snapshot = plan if plan and plan["boot_path"] == target_snapshot else None
        self.install_running = True
        self.progress_label.configure(text="Installation started — checking the selected disk.")
        self.back_btn.configure(state="disabled")
        self.theme_button.configure(state="disabled")
        self.next_btn.configure(state="disabled")
        self.root.protocol("WM_DELETE_WINDOW", self.cancel)
        self.show_active_bar()

        def worker():
            credential_path = None
            network_path = None
            pool_plan_path = None
            try:
                fd, credential_path = tempfile.mkstemp(prefix="lightnas-admin-", dir="/run")
                os.fchmod(fd, 0o600)
                with os.fdopen(fd, "w") as file:
                    file.write(password_snapshot)
                network_fd, network_path = tempfile.mkstemp(prefix="lightnas-network-", dir="/run")
                os.fchmod(network_fd, 0o600)
                with os.fdopen(network_fd, "w") as network_file:
                    json.dump(config_snapshot, network_file)
                env = dict(os.environ)
                env.pop("LIGHTNAS_INSTALL_STORAGE_PLAN", None)
                if plan_snapshot:
                    plan_fd, pool_plan_path = tempfile.mkstemp(prefix="lightnas-storage-plan-", dir="/run")
                    with os.fdopen(plan_fd, "w", encoding="utf-8") as plan_file:
                        json.dump(plan_snapshot, plan_file)
                    env["LIGHTNAS_INSTALL_STORAGE_PLAN"] = pool_plan_path
                env.update(LIGHTNAS_INSTALL_GUI_PROGRESS="1",
                           LIGHTNAS_INSTALL_NETWORK_CONFIG=network_path,
                           LIGHTNAS_ERASE_CONFIRM=confirmation,
                           LIGHTNAS_INSTALL_ADMIN=admin_snapshot,
                           LIGHTNAS_INSTALL_PASSWORD_FILE=credential_path,
                           LIGHTNAS_INSTALL_HOSTNAME=hostname_snapshot,
                           LIGHTNAS_INSTALL_FQDN=fqdn_snapshot,
                           LIGHTNAS_INSTALL_TIMEZONE=timezone_snapshot)
                process = subprocess.Popen(
                    ["/bin/bash", os.path.join(HERE, "lightnas-native-install.sh"), target_snapshot],
                    env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
                # Preserve the full installation log if VirtualBox/Xorg exits
                # before the GUI can show an error or the final success screen.
                with open("/var/log/lightnas-native-install.log", "a", encoding="utf-8") as install_log:
                    for line in process.stdout:
                        install_log.write(line)
                        if display_install_log_line(line):
                            install_log.flush()
                            self.events.put(("line", line))
                    code = process.wait()
                    install_log.write(f"LightNAS installer exit code: {code}\n")
                    install_log.flush()
                self.events.put(("done", code))
            except OSError as error:
                self.events.put(("error", str(error)))
            finally:
                for path in (credential_path, network_path, pool_plan_path):
                    if path:
                        try:
                            os.unlink(path)
                        except OSError:
                            pass
        threading.Thread(target=worker, daemon=True).start()
        self.root.after(150, self.poll)

    def show_active_bar(self):
        self.shell.pack_forget()
        self.active_bar = tk.Canvas(self.root, bg=BG, borderwidth=0, highlightthickness=0,
                                    takefocus=False)
        self.active_bar.pack(fill="both", expand=True)
        self.active_bar.bind("<Configure>", lambda _event: self.draw_active_bar())
        self.draw_active_bar()

    def draw_active_bar(self):
        bar = self.active_bar
        if bar is None:
            return
        width, height = bar.winfo_width(), bar.winfo_height()
        if width < 4 or height < 4:
            return
        span = min(680, max(1, width - 32))
        x, y = (width - span) / 2, height / 2
        percent = int(100 * float(self.progress_bar["value"]) / INSTALL_STAGES)
        stage_text = self.progress_label.cget("text").strip()
        bar.delete("all")
        bar.create_rectangle(x, y - 22, x + span, y + 22, fill=PANEL2, outline=BORDER)
        if percent:
            bar.create_rectangle(x, y - 22, x + span * percent / 100, y + 22, fill=GREEN, outline="")
        # A background behind the single in-bar stage keeps it legible across
        # both parts of the bar without a second label or any other controls.
        text = bar.create_text(width / 2, y, text=f"{stage_text}  ·  {percent}%",
                               fill=LIGHT, font=("DejaVu Sans", 11, "bold"),
                               width=max(1, span - 20), justify="center", tags=("stage",))
        box = bar.bbox(text)
        if box:
            plate = bar.create_rectangle(box[0] - 5, box[1] - 2, box[2] + 5, box[3] + 2,
                                         fill=BG, outline="")
            bar.tag_lower(plate, text)

    def hide_active_bar(self):
        if self.active_bar is not None:
            self.active_bar.destroy()
            self.active_bar = None
            self.shell.pack(fill="both", expand=True)

    def update_install_progress(self, line):
        tag, separator, data = line.partition(":")
        if tag != "LIGHTNAS_STAGE" or not separator:
            return
        number, separator, label = data.strip().partition(":")
        if not separator or not re.fullmatch("[1-5]", number) or not label.strip():
            return
        stage = int(number)
        if stage < self.install_stage:
            return
        self.install_stage = stage
        self.progress_label.configure(text=label.strip())
        self.progress_count.configure(text=f"Stage {stage} of {INSTALL_STAGES}")
        # A stage event marks its start, not its completion.
        self.progress_bar.configure(value=stage - 1)
        self.draw_active_bar()

    def poll(self):
        # File-copy logging may produce thousands of lines. Process a bounded
        # batch per Tk frame so the graphical installer stays responsive.
        for _ in range(150):
            if self.events.empty():
                break
            kind, value = self.events.get_nowait()
            if kind == "line":
                self.update_install_progress(value)
                self.log.configure(state="normal")
                self.log.insert("end", value)
                if int(self.log.index("end-1c").split(".")[0]) > 6000:
                    self.log.delete("1.0", "1000.0")
                self.log.see("end")
                self.log.configure(state="disabled")
            else:
                self.install_running = False
                self.hide_active_bar()
                self.install_done = kind == "done" and value == 0
                try:
                    record_gui_outcome("completed" if self.install_done else "failed")
                except OSError:
                    # The earlier "started" record still blocks an automatic
                    # fallback if the success/failure marker cannot be stored.
                    pass
                self.progress_label.configure(
                    text="Installation complete. Remove ISO and reboot." if self.install_done
                         else "Installation failed. Review the log before rebooting.",
                    fg=GREEN if self.install_done else WARNING)
                self.progress_count.configure(text="Complete" if self.install_done else "Stopped")
                if self.install_done:
                    self.progress_bar.configure(value=INSTALL_STAGES)
                self.next_btn.configure(state="normal" if self.install_done else "disabled",
                                        text="Finish" if self.install_done else "Failed")
                if self.install_done:
                    self.button(self.content, "Reboot now (after removing ISO)", self.reboot, accent=True).pack(anchor="e")
                if self.install_done:
                    messagebox.showinfo("LightNAS", "Installation completed. Remove the installation media and reboot.")
                return
        self.root.after(150, self.poll)


if __name__ == "__main__":
    if os.geteuid() != 0:
        raise SystemExit("Run the LightNAS installer as root")
    root = tk.Tk()
    Wizard(root)
    root.mainloop()

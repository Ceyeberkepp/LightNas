"""Read-only Btrfs pool planning for the graphical install/first-run flow.

This module deliberately does not discover or format disks. The installed
storage agent re-identifies devices and must issue its own impact preview.
"""
from collections import Counter
import re

PROFILES = {
    "single": ("Single / JBOD", "No disk-failure protection"),
    "raid0": ("RAID 0 · Stripe", "No disk-failure protection"),
    "raid1": ("RAID 1 · Mirror", "Can tolerate one disk failure"),
    "raid10": ("RAID 10 · Striped mirrors", "Can tolerate any one disk failure"),
}


def eligible_data_drives(inventory, boot_path):
    """Keep only stable, distinct whole disks with complete blank-state evidence."""
    def identity(disk):
        return str(disk.get("wwn") or disk.get("serial") or "").strip()
    if not boot_path or not any(d.get("path") == boot_path and d.get("type") == "disk" for d in inventory):
        return []
    counts = Counter(identity(d) for d in inventory if d.get("type") == "disk")
    paths = Counter(d.get("path") for d in inventory)
    return [
        d for d in inventory
        if d.get("type") == "disk" and d.get("path") != boot_path
        and re.fullmatch(r"/dev/(sd[a-z]+|vd[a-z]+|nvme[0-9]+n[0-9]+)", str(d.get("path") or ""))
        and paths[d["path"]] == 1 and identity(d) and counts[identity(d)] == 1
        and d.get("read_only") is False and d.get("removable") is False
        and d.get("system") is False
        and isinstance(d.get("size"), int) and d["size"] >= 1024**3
        and all(d.get(field) == [] for field in ("partitions", "mounts", "holders", "signatures"))
    ]


def layouts_for(count):
    if not 1 <= count <= 16:
        return ()
    if count == 1:
        return ("single",)
    layouts = ("raid1", "single", "raid0")
    return layouts + ("raid10",) if count >= 4 and count % 2 == 0 else layouts


def plan_pool(inventory, boot_path, selected_paths, profile=None):
    allowed = {disk["path"]: disk for disk in eligible_data_drives(inventory, boot_path)}
    if len(set(selected_paths)) != len(selected_paths) or any(path not in allowed for path in selected_paths):
        raise ValueError("Choose distinct blank data drives, not the system drive.")
    choices = layouts_for(len(selected_paths))
    if not choices:
        raise ValueError("Select between one and sixteen eligible data drives.")
    profile = profile or choices[0]
    if profile not in choices:
        raise ValueError("That RAID layout is not available for this drive count.")
    disks = [allowed[path] for path in selected_paths]
    total = sum(d["size"] for d in disks)
    smallest = min(d["size"] for d in disks)
    capacity = {
        "single": total,
        "raid0": smallest * len(disks),
        "raid1": min(total // 2, total - max(d["size"] for d in disks)),
        "raid10": smallest * (len(disks) // 2),
    }[profile]
    label, protection = PROFILES[profile]
    return {
        "filesystem": "btrfs", "profile": profile, "layout": label,
        "protection": protection, "capacity_estimate_bytes": capacity,
        "available_profiles": choices, "recommendation": choices[0],
        "action": "filesystem.create" if len(disks) == 1 else "pool.create",
        "drives": [{"path": d["path"], "serial": d.get("serial"), "wwn": d.get("wwn"),
                    "size": d["size"]} for d in disks],
    }


def probe_data_inventory(run=None, sys_class=None):
    """Read disk identities and safety observations; never invoke a writer."""
    import json
    from pathlib import Path
    import subprocess

    def default_run(*argv):
        return subprocess.run(argv, capture_output=True, text=True, check=True, timeout=4).stdout

    run = run or default_run
    sys_class = Path(sys_class or "/sys/class/block")
    try:
        disks = json.loads(run("lsblk", "--json", "--bytes", "--tree", "-o",
                               "NAME,KNAME,PATH,TYPE,SIZE,RO,RM,SERIAL,WWN,MOUNTPOINTS"))["blockdevices"]
        if not isinstance(disks, list):
            return []
    except (KeyError, ValueError, OSError, subprocess.SubprocessError):
        return []
    inventory = []
    for disk in disks:
        if not isinstance(disk, dict) or disk.get("type") != "disk":
            continue
        kname = str(disk.get("kname") or "")
        path = str(disk.get("path") or "")
        mounts = disk.get("mountpoints")
        children = disk.get("children", [])
        signatures = None
        holders = None
        if (disk.get("ro") is False and disk.get("rm") is False and isinstance(mounts, list)
                and not any(mounts) and children == []
                and re.fullmatch(r"(sd[a-z]+|vd[a-z]+|nvme[0-9]+n[0-9]+)", kname)
                and path == "/dev/" + kname):
            try:
                holders = sorted(entry.name for entry in (sys_class / kname / "holders").iterdir())
                signatures = json.loads(run("wipefs", "--no-act", "--json", "--output", "TYPE", "--", path))["signatures"]
                if not isinstance(signatures, list):
                    signatures = None
            except (KeyError, ValueError, OSError, subprocess.SubprocessError):
                pass
        inventory.append({
            "type": "disk", "path": path, "size": disk.get("size"), "serial": disk.get("serial"),
            "wwn": disk.get("wwn"), "read_only": disk.get("ro"), "removable": disk.get("rm"),
            "system": bool(any(mounts)) if isinstance(mounts, list) else None,
            "mounts": [mount for mount in mounts if mount] if isinstance(mounts, list) else None,
            "partitions": children, "holders": holders, "signatures": signatures,
        })
    return inventory

#!/usr/bin/env python3
"""Select the appliance management IPv4, not container/VM overlay addresses."""
import ipaddress
import json
import os
import subprocess
import sys

def select_management_ip(routes, interfaces, explicit=""):
    assigned = {}
    for interface in interfaces:
        if "UP" not in interface.get("flags", []):
            continue
        for info in interface.get("addr_info", []):
            if info.get("family") != "inet" or info.get("scope") != "global":
                continue
            try:
                address = ipaddress.IPv4Address(info["local"])
            except (KeyError, ValueError):
                continue
            if address.is_loopback or address.is_unspecified or address.is_link_local:
                continue
            assigned.setdefault(interface["ifname"], []).append(
                (str(address), bool(info.get("secondary") or info.get("deprecated"))))
    if explicit:
        if any(explicit == address for entries in assigned.values() for address, _ in entries):
            return explicit
        raise ValueError("LIGHTNAS_MANAGEMENT_IP is not an assigned, active global IPv4 address")
    for route in sorted(routes, key=lambda r: int(r.get("metric", 0))):
        if "linkdown" in route.get("flags", []):
            continue
        candidates = assigned.get(route.get("dev"), [])
        if not candidates:
            continue
        preferred = route.get("prefsrc")
        if any(address == preferred for address, _ in candidates):
            return preferred
        return sorted(candidates, key=lambda item: item[1])[0][0]
    raise ValueError("No active IPv4 default-route interface; set LIGHTNAS_MANAGEMENT_IP to the appliance LAN address")

def main():
    try:
        routes = json.loads(subprocess.check_output(["ip", "-j", "-4", "route", "show", "default"], text=True))
        interfaces = json.loads(subprocess.check_output(["ip", "-j", "-4", "addr", "show"], text=True))
        print(select_management_ip(routes, interfaces, os.environ.get("LIGHTNAS_MANAGEMENT_IP", "").strip()))
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"LightNAS management address detection failed: {error}", file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())

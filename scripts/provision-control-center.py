#!/usr/bin/env python3
"""Provision publisher-supplied public trust anchors, never appliance credentials."""
import argparse
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit

MAX_PROFILE = 16384
ED25519_SPKI = bytes.fromhex("302a300506032b6570032100")


def public_key(value):
    if not isinstance(value, str):
        raise ValueError("public key is required")
    match = re.fullmatch(r"-----BEGIN PUBLIC KEY-----\n([A-Za-z0-9+/=\n]+)\n-----END PUBLIC KEY-----\n?", value)
    if not match:
        raise ValueError("only Ed25519 public PEM keys are allowed")
    raw = base64.b64decode(match.group(1).replace("\n", ""), validate=True)
    if len(raw) != 44 or not raw.startswith(ED25519_SPKI):
        raise ValueError("expected Ed25519 SPKI public key")
    return "-----BEGIN PUBLIC KEY-----\n" + base64.b64encode(raw).decode("ascii") + "\n-----END PUBLIC KEY-----\n"


def normalize_profile(profile):
    if not isinstance(profile, dict) or set(profile) != {"version", "origin", "licensePublicKeyPem", "updatePublicKeyPem"} or type(profile["version"]) != int or profile["version"] != 1:
        raise ValueError("invalid Control Center profile fields")
    origin = profile["origin"]
    if not isinstance(origin, str) or not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", origin):
        raise ValueError("Control Center requires an HTTPS origin without credentials or a path")
    url = urlsplit(origin)
    host = url.hostname
    if not host or url.port == 0:
        raise ValueError("invalid HTTPS endpoint")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if not re.fullmatch(r"(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[A-Za-z]{2,63}", host) or host.lower().endswith((".local", ".localhost", ".internal", ".invalid", ".test", ".example", ".lan", ".home")):
            raise ValueError("public DNS name required; private test managers must be configured separately")
    else:
        if not address.is_global:
            raise ValueError("private manager addresses cannot be bundled in customer appliances")
    license_key = public_key(profile["licensePublicKeyPem"])
    update_key = public_key(profile["updatePublicKeyPem"])
    if license_key == update_key:
        raise ValueError("license and update trust keys must be distinct")
    return origin.rstrip("/"), license_key, update_key


def load_profile(path):
    with path.open("rb") as file:
        raw = file.read(MAX_PROFILE + 1)
    if len(raw) > MAX_PROFILE:
        raise ValueError("Control Center profile exceeds size limit")
    return normalize_profile(json.loads(raw))


def write_new(path, text):
    # Never replace a preexisting trust anchor or operator configuration.
    if path.is_symlink():
        raise ValueError("refusing symlink at " + str(path))
    if path.exists():
        if path.read_text() != text:
            raise ValueError("existing trust anchor differs; rotate explicitly")
        return
    fd, temp = tempfile.mkstemp(prefix=".control-center-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(text)
            file.flush()
            os.fchmod(file.fileno(), 0o644)
            os.fsync(file.fileno())
        os.link(temp, path)  # atomic create, does not overwrite
    finally:
        os.unlink(temp)


def provision(profile, target):
    config = target / "etc/lightnas"
    if config.is_symlink():
        raise ValueError("refusing symlink configuration directory")
    defaults = config / "control-center-defaults.env"
    if defaults.is_symlink():
        raise ValueError("refusing symlink defaults file")
    if defaults.exists():
        return "preserved existing Control Center defaults"
    origin, license_key, update_key = profile
    config.mkdir(parents=True, exist_ok=True)
    # Key material first; default environment last. No activation or network IO.
    write_new(config / "publisher-license-public.pem", license_key)
    write_new(config / "publisher-update-public.pem", update_key)
    write_new(defaults,
        "LIGHTNAS_LICENSE_SERVER_URL=" + origin + "/api/v1/license/verify\n"
        "LIGHTNAS_LICENSE_PUBLIC_KEY_FILE=/etc/lightnas/publisher-license-public.pem\n"
        "LIGHTNAS_UPDATE_MANIFEST_URL=" + origin + "/api/v1/updates/manifest\n"
        "LIGHTNAS_UPDATE_PUBLIC_KEY_FILE=/etc/lightnas/publisher-update-public.pem\n")
    return "Control Center license and signed-update defaults provisioned"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--target", type=Path, default=Path("/"))
    parser.add_argument("--required", action="store_true")
    args = parser.parse_args()
    try:
        if not args.profile.is_file():
            if args.required:
                raise ValueError("publisher Control Center profile missing")
            print("No publisher Control Center profile; manual/test configuration is unchanged.")
            return
        print(provision(load_profile(args.profile), args.target))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Control Center provisioning failed: {error}\n")


if __name__ == "__main__":
    main()

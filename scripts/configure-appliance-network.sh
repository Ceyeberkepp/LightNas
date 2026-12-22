#!/usr/bin/env bash
# Configure the LightNAS appliance LAN automatically.
#
# Wired uplink:
#   physical NIC -> virbr0 -> LightNAS host + VMs + native LXC containers
#
# Wi-Fi uplink:
#   keep the Wi-Fi connection on the host; VM/container runtimes use routed/NAT
#   networking because a station-mode Wi-Fi NIC cannot be a transparent
#   Ethernet bridge on normal hardware.
set -Eeuo pipefail

BRIDGE="${LIGHTNAS_LAN_BRIDGE:-virbr0}"
STATE_DIR=/etc/lightnas
STATE_FILE="${STATE_DIR}/network.env"
CHOICE_FILE="${STATE_DIR}/network-choice.env"
# Read-only topology root; overridable so tests can use a fake sysfs.
SYSFS_NET="${LIGHTNAS_SYSFS_NET:-/sys/class/net}"
mkdir -p "${STATE_DIR}"

# Topology recorded by the previous boot, read before anything overwrites
# the state file. A bridge the operator created and confirmed through the
# checkpoint transaction is recorded here; boot may restore exactly that
# topology, never invent a new cutover.
previous_mode=""
previous_bridge=""
previous_uplink=""
if [[ -r "${STATE_FILE}" ]]; then
  previous_mode="$(sed -n 's/^LIGHTNAS_NETWORK_MODE=//p' "${STATE_FILE}" | tail -1)"
  previous_bridge="$(sed -n 's/^LIGHTNAS_LAN_BRIDGE=//p' "${STATE_FILE}" | tail -1)"
  previous_uplink="$(sed -n 's/^LIGHTNAS_UPLINK=//p' "${STATE_FILE}" | tail -1)"
fi

# WSL2's eth0, address, DNS and default route are provisioned by Windows.
# It is not a physical appliance uplink and must NEVER be moved into virbr0,
# enslaved, renamed, or managed by LightNAS's DHCP/NetworkManager bootstrap.
# Keep this check before any NIC discovery, probes, or network writes.
if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
  printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_NETWORK_ERROR=wsl-host-managed\n' >"${STATE_FILE}"
  echo "LightNAS network: WSL2 guest detected; preserving Windows-owned networking. Guest LAN passthrough requires separate validated support."
  exit 0
fi

preferred_uplink="${LIGHTNAS_UPLINK_PREFERENCE:-}"
if [[ -z "${preferred_uplink}" && -r "${CHOICE_FILE}" ]]; then
  preferred_uplink="$(sed -n 's/^LIGHTNAS_UPLINK_PREFERENCE=//p' "${CHOICE_FILE}" | tail -1)"
fi
if [[ -n "${preferred_uplink}" && ! "${preferred_uplink}" =~ ^[A-Za-z0-9_.:-]{1,32}$ ]]; then
  echo "LightNAS network: ignoring invalid saved uplink preference." >&2
  preferred_uplink=""
fi
if [[ -n "${preferred_uplink}" && ! -e "/sys/class/net/${preferred_uplink}" ]]; then
  echo "LightNAS network: saved interface ${preferred_uplink} is not currently present; using automatic discovery." >&2
  preferred_uplink=""
fi

bridge_uplink() {
  local port path
  if [[ -n "${preferred_uplink}" && -e "/sys/class/net/${preferred_uplink}" ]]; then
    printf '%s\n' "${preferred_uplink}"
    return 0
  fi
  if [[ -r "${STATE_FILE}" ]]; then
    port="$(sed -n 's/^LIGHTNAS_UPLINK=//p' "${STATE_FILE}" | tail -1)"
    [[ -n "${port}" && -e "/sys/class/net/${port}" ]] && { printf '%s\n' "${port}"; return 0; }
  fi
  for path in "/sys/class/net/${BRIDGE}/brif/"*; do
    [[ -e "${path}" ]] || continue
    port="$(basename "${path}")"
    [[ "${port}" =~ ^(veth|tap|tun|docker|br-|lightnas|lxcbr) ]] && continue
    printf '%s\n' "${port}"
    return 0
  done
  # Repair older partial conversions where virbr0 owns the host address but
  # the actual Ethernet interface was never attached as a bridge port.
  for path in /sys/class/net/*; do
    [[ -e "${path}" ]] || continue
    port="$(basename "${path}")"
    [[ "${port}" == "${BRIDGE}" || "${port}" == "lo" ]] && continue
    [[ "${port}" =~ ^(veth|tap|tun|docker|br-|lightnas|lxcbr|virbr) ]] && continue
    [[ -d "${path}/wireless" ]] && continue
    [[ "$(cat "${path}/operstate" 2>/dev/null || true)" =~ ^(up|unknown)$ ]] || continue
    printf '%s\n' "${port}"
    return 0
  done
  return 1
}

# Physical port of a specific bridge, ignoring guest veth/tap ports. A
# bridge with only guest ports is not a LAN bridge, whatever its name.
bridge_port_for() {
  local bridge="$1" path port
  [[ "${bridge}" =~ ^[A-Za-z0-9_.:-]{1,32}$ ]] || return 1
  for path in "${SYSFS_NET}/${bridge}/brif/"*; do
    [[ -e "${path}" ]] || continue
    port="$(basename "${path}")"
    [[ "${port}" =~ ^(veth|tap|tun|docker|br-|lightnas|lxcbr|virbr) ]] && continue
    [[ -d "${SYSFS_NET}/${port}/wireless" ]] && continue
    printf '%s\n' "${port}"
    return 0
  done
  return 1
}

# Restore an operator-confirmed bridge that NetworkManager did not bring
# back on its own after reboot. This only re-activates the exact bridge and
# bridge-slave profiles recorded from the previous boot, and only while
# both still exist with autoconnect enabled. It never creates profiles,
# never touches a topology the operator did not confirm, and leaves working
# standalone management networking alone if activation fails.
repair_confirmed_bridge() {
  local slave autoconnect profile
  [[ "${previous_mode}" == "bridge" ]] || return 1
  [[ "${previous_bridge}" =~ ^[A-Za-z0-9_.:-]{1,32}$ ]] || return 1
  [[ "${previous_uplink}" =~ ^[A-Za-z0-9_.:-]{1,32}$ ]] || return 1
  [[ "${previous_bridge}" != "${previous_uplink}" ]] || return 1
  [[ -e "${SYSFS_NET}/${previous_uplink}" ]] || return 1
  [[ -d "${SYSFS_NET}/${previous_uplink}/wireless" ]] && return 1
  command -v nmcli >/dev/null 2>&1 || return 1
  slave="${previous_bridge}-${previous_uplink}"
  for profile in "${previous_bridge}" "${slave}"; do
    autoconnect="$(nmcli -t -f connection.autoconnect connection show "${profile}" 2>/dev/null)" || return 1
    [[ "${autoconnect}" == "yes" ]] || return 1
  done
  echo "LightNAS network: restoring confirmed LAN bridge ${previous_bridge} on ${previous_uplink}."
  nmcli --wait 30 connection up "${previous_bridge}" >/dev/null 2>&1 || return 1
  nmcli --wait 30 connection up "${slave}" >/dev/null 2>&1 || return 1
  return 0
}

# Host bridge sysctl/firewall changes are not part of read-only discovery.
# No automatic bridge mutation is permitted during install or repair, other
# than re-activating the operator-confirmed bridge above.

derive_managed_lan_pool() {
  local dev="$1" cidr gateway
  cidr="$(ip -4 -o addr show dev "$dev" scope global 2>/dev/null | awk 'NR==1{print $4}')"
  gateway="$(ip -4 route show default dev "$dev" 2>/dev/null | awk 'NR==1{for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}')"
  [[ -n "$cidr" && -n "$gateway" ]] || return 1
  python3 - "$cidr" "$gateway" <<'PY'
import ipaddress, sys
iface=ipaddress.ip_interface(sys.argv[1])
net=iface.network
host=iface.ip
gateway=ipaddress.ip_address(sys.argv[2])
usable=max(0, net.num_addresses-2)
if usable < 60:
    raise SystemExit(1)
start_index=50 if usable >= 200 else max(2, usable//4)
end_index=200 if usable >= 200 else max(start_index, usable-5)
start=net.network_address + start_index
end=net.network_address + end_index
while start in {host, gateway} and start < end:
    start += 1
while end in {host, gateway} and end > start:
    end -= 1
print(f"LIGHTNAS_CONTAINER_SUBNET={net.with_prefixlen}")
print(f"LIGHTNAS_CONTAINER_POOL_START={start}")
print(f"LIGHTNAS_CONTAINER_POOL_END={end}")
print(f"LIGHTNAS_CONTAINER_GATEWAY={gateway}")
print(f"LIGHTNAS_HOST_ADDRESS={host}")
PY
}

# When LightNAS itself runs inside another container (for example Proxmox
# LXC), never move the appliance management IP or default route away from the
# existing outer-provided interface. The outer hypervisor owns that veth
# topology and moving the address to an inner bridge can disconnect LightNAS.
#
# Direct-LAN inner containers are used only when macvlan can be created on the
# existing uplink. Otherwise report unavailable LAN passthrough without moving management networking.
container_kind="$(systemd-detect-virt --container 2>/dev/null || true)"
if [[ -n "$container_kind" && "$container_kind" != "none" ]]; then
  nested_uplink="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
  [[ -n "$nested_uplink" && -e "/sys/class/net/$nested_uplink" ]] || nested_uplink=eth0

  nested_mode="${LIGHTNAS_NESTED_LAN_MODE:-auto}"
  if [[ "${nested_mode}" != "nat" ]]; then
    macvlan_probe="lnmv-probe-$$"
    if ip link add link "$nested_uplink" name "$macvlan_probe" type macvlan mode bridge >/dev/null 2>&1; then
      ip link delete "$macvlan_probe" >/dev/null 2>&1 || true
      pool_state="$(derive_managed_lan_pool "$nested_uplink" || true)"
      printf 'LIGHTNAS_NETWORK_MODE=nested-macvlan\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_CONTAINER_PARENT=%s\n%s\n' "$nested_uplink" "$nested_uplink" "$pool_state" >"$STATE_FILE"
      echo "LightNAS network: nested appliance detected; direct LAN is available through macvlan on $nested_uplink."
      exit 0
    fi

    ipvlan_probe="lniv-probe-$$"
    if ip link add link "$nested_uplink" name "$ipvlan_probe" type ipvlan mode l2 >/dev/null 2>&1; then
      ip link delete "$ipvlan_probe" >/dev/null 2>&1 || true
      pool_state="$(derive_managed_lan_pool "$nested_uplink" || true)"
      printf 'LIGHTNAS_NETWORK_MODE=nested-ipvlan\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_CONTAINER_PARENT=%s\n%s\n' "$nested_uplink" "$nested_uplink" "$pool_state" >"$STATE_FILE"
      echo "LightNAS network: macvlan is unavailable; direct LAN is available through ipvlan on $nested_uplink."
      exit 0
    fi
  fi

  # Never silently create the obsolete lightnas0 / 10.77.0.0/24 subnet.
  # An LXC guest cannot turn eth0 into a transparent bridge itself: the outer
  # Proxmox host must allow additional guest MACs and macvlan/ipvlan, or expose
  # a supported bridged interface. Do not move the management address.
  printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_NETWORK_ERROR=direct-lan-unavailable\n' "$nested_uplink" >"$STATE_FILE"
  echo "LightNAS network: direct LAN is unavailable on $nested_uplink; guest creation must wait. Enable permitted macvlan/ipvlan/bridged networking on Proxmox. The host eth0 IP is unchanged." >&2
  exit 0
fi

is_virtual_name() {
  [[ "${1:-}" =~ ^(lo|docker[0-9]*|virbr[0-9]*|lightnas[0-9]*|lxcbr[0-9]*|br-[A-Fa-f0-9]+|veth.*|tap.*|tun.*)$ ]]
}

discover_wired_uplink() {
  local path name first="" carrier=""
  if [[ -n "${preferred_uplink}" && -e "/sys/class/net/${preferred_uplink}" && ! -d "/sys/class/net/${preferred_uplink}/wireless" ]]; then
    printf '%s\n' "${preferred_uplink}"
    return 0
  fi
  for path in /sys/class/net/*; do
    [[ -e "${path}" ]] || continue
    name="$(basename "${path}")"
    is_virtual_name "${name}" && continue
    [[ -d "${path}/wireless" ]] && continue
    [[ "$(cat "${path}/type" 2>/dev/null || true)" == "1" ]] || continue
    [[ -n "${first}" ]] || first="${name}"
    carrier="$(cat "${path}/carrier" 2>/dev/null || true)"
    if [[ "${carrier}" == "1" ]]; then
      printf '%s\n' "${name}"
      return 0
    fi
  done
  [[ -n "${first}" ]] && printf '%s\n' "${first}"
}

# Read-only ownership preflight. A missing IPv4 default route is NOT
# evidence that LightNAS owns this appliance's physical management NIC.
has_existing_network_ownership() {
  local config ipv4 ipv6 nm_profiles iface_policy
  # Capture the full result: grep -q under pipefail can SIGPIPE an upstream
  # command and accidentally label an owned NIC as unconfigured.
  if ! ipv4="$(ip -4 -o addr show scope global 2>/dev/null)"; then return 0; fi
  if ! ipv6="$(ip -6 -o addr show scope global 2>/dev/null)"; then return 0; fi
  [[ -z "$ipv4" && -z "$ipv6" ]] || return 0
  if command -v nmcli >/dev/null 2>&1; then
    # An unreadable management profile database means ownership is unknown.
    # Refuse to take control if detection is unavailable.
    if ! nm_profiles="$(nmcli -t -f UUID connection show 2>/dev/null)"; then
      return 0
    fi
    [[ -z "$nm_profiles" ]] || return 0
  fi
  # Include vendor and generated configuration, not only /etc. These
  # managers can own an interface before it has acquired any address.
  # NetworkManager keyfiles need not have a .nmconnection suffix.
  for config in /etc/systemd/network/*.network /run/systemd/network/*.network \
                /usr/lib/systemd/network/*.network /lib/systemd/network/*.network \
                /etc/netplan/*.yaml /etc/netplan/*.yml \
                /run/netplan/*.yaml /run/netplan/*.yml \
                /lib/netplan/*.yaml /lib/netplan/*.yml \
                /etc/NetworkManager/system-connections/* \
                /run/NetworkManager/system-connections/* \
                /usr/lib/NetworkManager/system-connections/*; do
    [[ -f "${config}" ]] && return 0
  done
  # Read all input without a short-circuiting pipeline. Inspection errors
  # mean ownership is unknown, never permission to initialize the NIC.
  for config in /etc/network/interfaces /etc/network/interfaces.d/*; do
    [[ -e "${config}" ]] || continue
    [[ -f "${config}" && -r "${config}" ]] || return 0
    if ! iface_policy="$(awk '$1 == "iface" && $2 != "lo" { owned = 1 }
      $1 == "source" || $1 == "source-directory" { owned = 1 }
      END { if (owned) print "owned" }' "${config}")"; then
      return 0
    fi
    [[ -z "${iface_policy}" ]] || return 0
  done
  return 1
}

bootstrap_error=""
bootstrap_wired_dhcp() {
  local uplink profile nm_profiles
  uplink="${1:-}"
  [[ -n "${uplink}" ]] || uplink="$(discover_wired_uplink || true)"
  [[ -n "${uplink}" ]] || return 1

  # An existing static/leased address is potentially remote management;
  # never replace its profile merely because the default route is missing.
  if ip -4 addr show dev "${uplink}" scope global 2>/dev/null | grep -q 'inet '; then
    echo "LightNAS network: existing IPv4 address on ${uplink} preserved; DHCP repair requires explicit approval." >&2
    return 1
  fi

  # Only an unconfigured first-boot interface may be initialized here.
  # Do not replace NetworkManager, netplan, networkd or IPv6-only policy.
  if has_existing_network_ownership; then
    bootstrap_error="existing-network-policy-approval-required"
    echo "LightNAS network: existing host policy detected; unattended DHCP takeover of ${uplink} refused." >&2
    return 1
  fi
  echo "LightNAS network: unconfigured ${uplink}; attempting first-boot DHCP."
  if command -v nmcli >/dev/null 2>&1; then
    # Never use 'nmcli device connect': it can reactivate a dormant host
    # profile. Never mutate any existing profile during unattended install.
    profile="lightnas-auto-${uplink}"
    if ! nm_profiles="$(nmcli -t -f NAME connection show 2>/dev/null)"; then
      bootstrap_error="existing-network-policy-approval-required"
      echo "LightNAS network: cannot inspect NM profiles; DHCP takeover refused." >&2
      return 1
    fi
    # A profile appearing since preflight may belong to another manager.
    # Any existing profile requires review, regardless of its name.
    if [[ -n "${nm_profiles}" ]]; then
      bootstrap_error="existing-network-policy-approval-required"
      echo "LightNAS network: existing NM profiles detected; DHCP takeover refused." >&2
      return 1
    fi
    systemctl enable NetworkManager.service >/dev/null 2>&1 || true
    systemctl start NetworkManager.service >/dev/null 2>&1 || true
    ip link set "${uplink}" up >/dev/null 2>&1 || true
    nmcli device set "${uplink}" managed yes >/dev/null 2>&1 || true
    if ! nmcli connection add type ethernet ifname "${uplink}" con-name "${profile}" connection.autoconnect yes ipv4.method auto ipv6.method auto >/dev/null 2>&1; then
      bootstrap_error="first-boot-dhcp-profile-creation-failed"
      return 1
    fi
    nmcli connection up "${profile}" >/dev/null 2>&1 || true
  elif command -v dhclient >/dev/null 2>&1; then
    ip link set "${uplink}" up >/dev/null 2>&1 || true
    dhclient -1 -v "${uplink}" >/dev/null 2>&1 || true
  fi

  for _ in {1..40}; do
    if ip -4 addr show dev "${uplink}" scope global 2>/dev/null | grep -q 'inet ' \
      && ip -4 route show default dev "${uplink}" 2>/dev/null | grep -q .; then
      echo "LightNAS network: DHCP is active on ${uplink}."
      return 0
    fi
    sleep 1
  done

  echo "LightNAS network: ${uplink} is detected but did not receive a DHCP lease/default route." >&2
  return 1
}

default_dev="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
default_gw="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}')"

# Reboot-proofing for a confirmed bridge: if the bridge did not come back
# (no default route, or the standalone uplink profile won the NIC), restore
# the recorded topology before declaring guest networking pending.
if [[ -z "${default_dev}" || "${default_dev}" == "${previous_uplink}" ]]; then
  if repair_confirmed_bridge; then
    default_dev="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
    default_gw="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}')"
  fi
fi

# Changing the active management uplink is a network cutover. Preferences
# only declare intent: never disconnect/reconfigure an existing uplink during
# unattended install, upgrades or retries.
if [[ -n "${preferred_uplink}" && "${default_dev}" != "${preferred_uplink}" \
      && "$(bridge_port_for "${default_dev}" || true)" != "${preferred_uplink}" ]]; then
  printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_NETWORK_ERROR=approved-uplink-switch-required\n' "${preferred_uplink}" >"${STATE_FILE}"
  echo "LightNAS network: saved uplink change requires a separately approved management migration." >&2
  exit 0
fi

if [[ -z "${default_dev}" ]]; then
  bootstrap_wired_dhcp "${preferred_uplink}" || true
  default_dev="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
  default_gw="$(ip -4 route show default 2>/dev/null | awk 'NR==1 {for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}')"
fi

if [[ -z "${default_dev}" ]]; then
  pending_uplink="$(discover_wired_uplink || true)"
  if [[ -n "${bootstrap_error}" ]]; then
    printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_NETWORK_ERROR=%s\n' "${pending_uplink}" "${bootstrap_error}" >"${STATE_FILE}"
  else
    printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_UPLINK=%s\n' "${pending_uplink}" >"${STATE_FILE}"
  fi
  echo "LightNAS network: no LAN DHCP/default route is available; guest networking will wait instead of creating a private fallback bridge." >&2
  exit 0
fi

# Read-only existing topology verification. A host that has already been
# bridged by its operator may continue using that existing configuration,
# but automated install/repair MUST NOT alter a management uplink, NM
# profiles, persistent networkd files, libvirt networks or bridge sysctls.
# Any bridge name counts (lnbr0, virbr0, br0, ...): what matters is that the
# default route leaves through a bridge with a real physical port, so host
# and guests share the LAN after every reboot.
if [[ -d "${SYSFS_NET}/${default_dev}/bridge" ]]; then
  uplink="$(bridge_port_for "${default_dev}" || true)"
  if [[ -z "${uplink}" ]]; then
    printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_LAN_BRIDGE=%s\nLIGHTNAS_NETWORK_ERROR=bridge-uplink-missing\n' \
      "${default_dev}" >"${STATE_FILE}"
    echo "LightNAS network: bridge ${default_dev} has no physical uplink port; guest LAN networking will wait instead of claiming a LAN bridge." >&2
    exit 0
  fi
  pool_state="$(derive_managed_lan_pool "${default_dev}" || true)"
  printf 'LIGHTNAS_NETWORK_MODE=bridge\nLIGHTNAS_LAN_BRIDGE=%s\nLIGHTNAS_UPLINK=%s\n%s\n' \
    "${default_dev}" "${uplink}" "${pool_state}" >"${STATE_FILE}"
  echo "LightNAS network: existing ${default_dev} bridge detected on ${uplink}; preserving host and guest networking."
  exit 0
fi

# Wi-Fi station interfaces cannot be transparently bridged. Discovery here
# preserves the existing uplink; existing separately configured NAT stays put.
if [[ -d "/sys/class/net/${default_dev}/wireless" ]] || {
  command -v iw >/dev/null 2>&1 && iw dev "${default_dev}" info >/dev/null 2>&1
}; then
  printf 'LIGHTNAS_NETWORK_MODE=wifi-nat\nLIGHTNAS_UPLINK=%s\n' "${default_dev}" >"${STATE_FILE}"
  echo "LightNAS network: Wi-Fi uplink ${default_dev} preserved; no bridge cutover attempted."
  exit 0
fi

if is_virtual_name "${default_dev}"; then
  printf 'LIGHTNAS_NETWORK_MODE=virtual-uplink\nLIGHTNAS_UPLINK=%s\n' "${default_dev}" >"${STATE_FILE}"
  echo "LightNAS network: virtual uplink ${default_dev} preserved."
  exit 0
fi

# Physical ethernet cutovers require an immutable, approved, journalled plan
# with verified reboot-safe rollback. That transaction is not implemented.
# Even an operator-provided environment variable must NEVER bypass this.
# Preserve working management DHCP/static configuration and guest networks.
printf 'LIGHTNAS_NETWORK_MODE=pending-uplink\nLIGHTNAS_UPLINK=%s\nLIGHTNAS_NETWORK_ERROR=physical-bridge-approval-required\n' \
  "${default_dev}" >"${STATE_FILE}"
echo "LightNAS network: physical management uplink ${default_dev} preserved. Guest bridge migration needs an approved rollback-capable transaction." >&2
exit 0

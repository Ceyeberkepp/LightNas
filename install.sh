#!/usr/bin/env bash
set -Eeuo pipefail

REPOSITORY_URL="${LIGHTNAS_REPOSITORY_URL:-https://github.com/Ceyeberkepp/LightNas.git}"
INSTALL_DIRECTORY="${LIGHTNAS_INSTALL_DIRECTORY:-/opt/lightnas}"
DATA_DIRECTORY="${LIGHTNAS_DATA_DIRECTORY:-/var/lib/lightnas}"
SERVICE_NAME="lightnas"
EXISTING_INSTALL=0
[[ -d "${INSTALL_DIRECTORY}/.git" ]] && EXISTING_INSTALL=1
APT_UPDATED=0

apt_update_once() {
  if [[ "${APT_UPDATED}" != "1" ]]; then
    apt-get update
    APT_UPDATED=1
  fi
}

package_installed() {
  dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q '^install ok installed$'
}

install_missing_packages() {
  local missing=() package
  for package in "$@"; do
    package_installed "$package" || missing+=("$package")
  done
  if [[ "${#missing[@]}" -eq 0 ]]; then
    return 0
  fi
  apt_update_once
  echo "      Installing missing packages: ${missing[*]}"
  apt-get -o DPkg::Lock::Timeout=300 install -y --no-install-recommends "${missing[@]}"
}

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this installer as root: curl ... | sudo bash" >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This installer currently supports Debian and Ubuntu systems." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

LIGHTNAS_ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"
case "${LIGHTNAS_ARCH}" in
  x86_64) LIGHTNAS_ARCH=amd64 ;;
  aarch64) LIGHTNAS_ARCH=arm64 ;;
  i386|i486|i586|i686) LIGHTNAS_ARCH=i386 ;;
  armv7l) LIGHTNAS_ARCH=armhf ;;
  armv6l) LIGHTNAS_ARCH=armel ;;
esac
case "${LIGHTNAS_ARCH}" in
  amd64|arm64|armhf|riscv64|i386|armel) ;;
  *) echo "Unsupported architecture: ${LIGHTNAS_ARCH}" >&2; exit 1 ;;
esac
# Keep LIGHTNAS_ALLOW_UNVALIDATED_ARCH accepted for older automation, but use
# native preflight rather than routing every architecture to an amd64 runtime.
if [[ "${LIGHTNAS_ARCH}" != amd64 ]]; then
  echo "Architecture ${LIGHTNAS_ARCH}: native installer path; hardware qualification is still pending."
fi
# Validated installer architecture: amd64. Targets remain labelled unqualified.
echo "Detected LightNAS architecture: ${LIGHTNAS_ARCH}"

echo "[1/6] Preparing native platform detection..."
install_missing_packages ca-certificates curl git gnupg python3
echo "      Updating LightNAS source..."
if [[ -d "${INSTALL_DIRECTORY}/.git" ]]; then
  # Never report a successful update if fetching/pulling failed.
  git -c safe.directory="${INSTALL_DIRECTORY}" -C "${INSTALL_DIRECTORY}" rev-parse --is-inside-work-tree >/dev/null
  # Root-run install is allowed to update an appliance checkout owned by
  # lightnas. Scope Git's trust to this invocation, not the user's global config.
  git -c safe.directory="${INSTALL_DIRECTORY}" -C "${INSTALL_DIRECTORY}" fetch origin main
  git -c safe.directory="${INSTALL_DIRECTORY}" -C "${INSTALL_DIRECTORY}" merge --ff-only FETCH_HEAD
elif [[ -e "${INSTALL_DIRECTORY}" ]]; then
  echo "Refusing to overwrite existing non-Git path: ${INSTALL_DIRECTORY}" >&2
  exit 1
else
  git clone --depth 1 "${REPOSITORY_URL}" "${INSTALL_DIRECTORY}"
fi

python3 "${INSTALL_DIRECTORY}/scripts/platform-preflight.py" --architecture "${LIGHTNAS_ARCH}" --report-native-vm
echo "      Checking system requirements..."
install_missing_packages \
  ca-certificates curl git gnupg python3 ffmpeg imagemagick qrencode acl novnc iproute2 nftables ufw samba openssh-server \
  tar gzip xz-utils zstd util-linux udev kmod fuse3 smartmontools nfs-kernel-server nfs-common cifs-utils lvm2 open-iscsi e2fsprogs btrfs-progs openssl rsync rclone certbot python3-certbot-dns-cloudflare

# Install userspace tools everywhere. Only a real host or VM can load its
# own kernel module; an LXC guest cannot grant itself access to the device.
if [[ ! -c /dev/fuse ]]; then
  if command -v systemd-detect-virt >/dev/null && systemd-detect-virt --container --quiet; then
    echo "      LDS: FUSE tools installed; this container must receive /dev/fuse from its host. For Proxmox, use the LightNAS Proxmox installer on the host."
  else
    modprobe fuse >/dev/null 2>&1 || true
    if [[ ! -c /dev/fuse ]]; then
      echo "      LDS: FUSE tools installed; the running kernel has no visible /dev/fuse. Native LDS mounts will be unavailable until the kernel supplies the device."
    fi
  fi
fi

# Keep any unrelated NAS update usable if the optional native package is
# unavailable. Never install an unverified executable or overwrite an old one.
lds_client_install=ok
if ! bash "${INSTALL_DIRECTORY}/scripts/install-lds-mount-client.sh" "$LIGHTNAS_ARCH"; then
  lds_client_install=failed
  echo '      LDS: Native client could not be installed; existing client, if present, was preserved.' >&2
fi

# Every architecture runs the same full application and runtime API contract.
echo "[2/6] Selecting native Node.js >=22 runtime..."
LIGHTNAS_ARCH="${LIGHTNAS_ARCH}" bash "${INSTALL_DIRECTORY}/scripts/install-node-runtime.sh"
NODE_BINARY="$(command -v node)"
# Fail early if an image ships broken executables or an incomplete Node.js
# installation. Install npm separately where the distribution splits it out.
for tool in curl git node npm; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "ERROR: Required installer tool missing: $tool" >&2
    exit 1
  fi
done
if ! npm --version >/dev/null 2>&1; then
  echo "ERROR: npm is installed but cannot execute." >&2
  exit 1
fi
if ! curl --version >/dev/null 2>&1 || ! git --version >/dev/null 2>&1; then
  echo "ERROR: curl or git is installed but cannot execute." >&2
  exit 1
fi
echo "      Verified: curl $(curl --version | head -n 1), git $(git --version), node $(node --version), npm $(npm --version)"

# System containers are a built-in LightNAS feature on every supported host.
# Install the LXC and bridge stack unconditionally so a new installation is
# ready to create containers with real LAN addresses without an extra setup
# flag. If LightNAS itself is nested, the host-agent will detect whether the
# outer environment permits nested namespaces/bridging and use NAT only as a
# compatibility fallback.
echo "      Installing native system-container engine and network bridge tools..."
runtime_packages=(
  lxc lxc-templates lxcfs uidmap bridge-utils debootstrap
  dnsmasq-base network-manager
)

# Archive-signing keyrings are distribution packages. apt-cache show can
# return metadata even when APT has no installable Candidate, so check the
# policy Candidate explicitly before adding an optional package.
apt_has_candidate() {
  local candidate
  candidate="$(apt-cache policy "$1" 2>/dev/null | awk '/Candidate:/{print $2; exit}')"
  [[ -n "$candidate" && "$candidate" != "(none)" ]]
}

for keyring in debian-archive-keyring ubuntu-keyring; do
  if apt_has_candidate "$keyring"; then
    runtime_packages+=("$keyring")
  else
    echo "      Optional package $keyring has no installable APT candidate; continuing."
  fi
done

# LibRaw improves camera RAW previews. Keep it optional so an architecture
# whose repository does not carry the package can still install LightNAS.
if apt_has_candidate libraw-bin; then
  runtime_packages+=(libraw-bin)
fi

# Network/distributed storage clients may be absent on an architecture. Install
# every available distribution client; creation reports a missing helper rather
# than silently removing its provider from the UI.
for storage_client in glusterfs-client ceph-common proxmox-backup-client; do
  if apt_has_candidate "$storage_client"; then
    runtime_packages+=("$storage_client")
  else
    echo "      Storage client $storage_client has no APT candidate on ${LIGHTNAS_ARCH}; existing mounts/API connections remain available."
  fi
done
install_missing_packages "${runtime_packages[@]}"
# Install ZFS userland when the distribution offers it; never force kernel modules
# or import pools on hosts/containers that do not expose a ZFS runtime.
if apt_has_candidate zfsutils-linux; then
  install_missing_packages zfsutils-linux
fi

# Debian repositories do not always carry the ubuntu-keyring package, but
# LightNAS offers Ubuntu system-container images as well as Debian images.
# Install Ubuntu's official archive keyring directly when the package has no
# installable Candidate so debootstrap can still verify Ubuntu releases.
if ! apt_has_candidate ubuntu-keyring; then
  install -d -m 0755 /usr/share/keyrings
  if [[ ! -s /usr/share/keyrings/ubuntu-archive-keyring.gpg ]]; then
    echo "      Installing Ubuntu archive keyring for Ubuntu container images..."
    curl -fsSL https://archive.ubuntu.com/ubuntu/project/ubuntu-archive-keyring.gpg \
      -o /usr/share/keyrings/ubuntu-archive-keyring.gpg
    chmod 0644 /usr/share/keyrings/ubuntu-archive-keyring.gpg
  fi
fi

# VM tooling is also installed on normal hosts. Nested appliances may opt in
# when their outer hypervisor exposes the required virtualization features.
if ! systemd-detect-virt --container >/dev/null 2>&1 || [[ "${LIGHTNAS_ENABLE_NESTED_RUNTIMES:-0}" == "1" ]]; then
  echo "      Checking native VM engine..."
  install_missing_packages \
    qemu-utils libvirt-daemon-system libvirt-clients virtinst
  case "${LIGHTNAS_ARCH}" in
    amd64|i386) install_missing_packages qemu-system-x86 ovmf ;;
    arm64|armhf|armel) install_missing_packages qemu-system-arm qemu-efi-aarch64 ;;
    riscv64) install_missing_packages qemu-system-misc opensbi ;;
  esac
fi

# Windows 11 virtual TPM and optional lab answer-file media; installed on
# x86_64 even on existing nested VM appliances (including source-only updates).
if [[ "$LIGHTNAS_ARCH" == amd64 ]]; then
  for pkg in swtpm swtpm-tools xorriso; do
    if apt_has_candidate "$pkg"; then install_missing_packages "$pkg"; fi
  done
  # Firmware branding must never block an otherwise healthy appliance update.
  # It is a separate, boot-tested, versioned non-Secure-Boot profile.
  if [[ "${LIGHTNAS_INSTALL_BRANDED_UEFI:-1}" == 1 ]] && command -v virsh >/dev/null 2>&1; then
    bash "${INSTALL_DIRECTORY}/scripts/firmware/fetch-ovmf.sh" || echo "      LightNAS branded UEFI unavailable; standard firmware remains unchanged."
  fi
fi


echo "[3/6] Installing LightNAS dependencies..."
# Install production dependencies only when package-lock.json changed or the
# dependency tree is missing. Ordinary source-only upgrades skip npm entirely.
install -d -m 0700 "${DATA_DIRECTORY}"
npm_stamp="${DATA_DIRECTORY}/.package-lock.sha256"
lock_hash=""
[[ -f "${INSTALL_DIRECTORY}/package-lock.json" ]] && lock_hash="$(sha256sum "${INSTALL_DIRECTORY}/package-lock.json" | awk '{print $1}')"
installed_hash="$(cat "${npm_stamp}" 2>/dev/null || true)"
if [[ ! -d "${INSTALL_DIRECTORY}/node_modules/ws" || ! -d "${INSTALL_DIRECTORY}/node_modules/@xterm/xterm" || "${lock_hash}" != "${installed_hash}" ]]; then
  echo "      Installing changed Node.js dependencies..."
  if [[ -f "${INSTALL_DIRECTORY}/package-lock.json" ]]; then
    npm --prefix "${INSTALL_DIRECTORY}" ci --omit=dev --no-audit --no-fund --prefer-offline
  else
    npm --prefix "${INSTALL_DIRECTORY}" install --omit=dev --no-audit --no-fund --prefer-offline
  fi
  [[ -n "${lock_hash}" ]] && printf '%s\n' "${lock_hash}" >"${npm_stamp}"
else
  echo "      Node.js dependencies unchanged; skipping npm install."
fi

# Do not silently skip broken or incomplete dependency trees on updates.
node -e 'for(const name of ["ws","@xterm/xterm","@xterm/addon-fit"]) require.resolve(name,{paths:[process.argv[1]]})' "${INSTALL_DIRECTORY}"
echo "      Node.js production dependencies verified."

echo "[4/6] Creating the service account and persistent storage..."
if ! id lightnas >/dev/null 2>&1; then
  useradd --system --home-dir "${DATA_DIRECTORY}" --shell /usr/sbin/nologin lightnas
fi
for group in libvirt kvm; do
  getent group "${group}" >/dev/null 2>&1 && usermod -aG "${group}" lightnas || true
done
# The application data root is writable by the unprivileged service account.
# NetworkManager rollback journals and backups cannot safely live there: the
# checkpoint implementation requires a separate root-owned private directory.
# Do not silently ignore a previously pending journal from an older installer.
legacy_checkpoint=/var/lib/lightnas/network-pending.json
if [[ -e "${legacy_checkpoint}" || -L "${legacy_checkpoint}" ]]; then
  echo "ERROR: Unconfirmed legacy network checkpoint at ${legacy_checkpoint}." >&2
  echo "Stop: recover and verify the saved NetworkManager profiles from the host console before upgrading." >&2
  exit 1
fi
install -d -o root -g root -m 0700 /var/lib/lightnas-network
install -d -o lightnas -g lightnas -m 0700 "${DATA_DIRECTORY}"
install -d -o lightnas -g lightnas -m 0700 "${DATA_DIRECTORY}/files"
install -d -o lightnas -g lightnas -m 0770 "${DATA_DIRECTORY}/storage" "${DATA_DIRECTORY}/storage/local"
install -d -o root -g lightnas -m 0750 /etc/lightnas
cat >/etc/lightnas/platform.env <<EOF
LIGHTNAS_ARCH=${LIGHTNAS_ARCH}
LIGHTNAS_PLATFORM_VALIDATED=$([[ "${LIGHTNAS_ARCH}" == "amd64" ]] && echo 1 || echo 0)
EOF
chown root:lightnas /etc/lightnas/platform.env
chmod 0640 /etc/lightnas/platform.env
python3 "${INSTALL_DIRECTORY}/scripts/platform-preflight.py" --architecture "${LIGHTNAS_ARCH}" --report-native-vm >/etc/lightnas/platform.json
chown root:lightnas /etc/lightnas/platform.json
chmod 0640 /etc/lightnas/platform.json

# On a fresh interactive install, enumerate real physical Ethernet and Wi-Fi
# adapters and let the administrator choose the management uplink. Existing
# installs keep their saved choice unless LIGHTNAS_RESELECT_UPLINK=1 is set.
select_lightnas_uplink() {
  local choice_file=/etc/lightnas/network-choice.env
  [[ "${EXISTING_INSTALL}" == "0" || "${LIGHTNAS_RESELECT_UPLINK:-0}" == "1" ]] || return 0
  [[ -t 0 && -t 1 ]] || return 0

  local -a devices=()
  local path name type carrier ipv4 state
  echo
  echo "=== LightNAS management network ==="
  while IFS= read -r path; do
    [[ -e "${path}" ]] || continue
    name="$(basename "${path}")"
    [[ "${name}" == "lo" || "${name}" =~ ^(docker|virbr|br-|veth|tap|tun|lightnas|lxcbr) ]] && continue
    [[ "$(cat "${path}/type" 2>/dev/null || true)" == "1" ]] || continue
    if [[ -d "${path}/wireless" ]]; then type="Wi-Fi"; else type="Ethernet"; fi
    carrier="$(cat "${path}/carrier" 2>/dev/null || true)"
    ipv4="$(ip -4 -o addr show dev "${name}" scope global 2>/dev/null | awk 'NR==1{print $4}')"
    state="$(cat "${path}/operstate" 2>/dev/null || true)"
    devices+=("${name}")
    printf '  %d) %-14s %-8s link=%-8s IPv4=%s\n' "${#devices[@]}" "${name}" "${type}" "${carrier:-${state:-unknown}}" "${ipv4:-none}"
  done < <(find /sys/class/net -mindepth 1 -maxdepth 1 -type l -print | sort)

  if [[ "${#devices[@]}" -eq 0 ]]; then
    echo "No physical Ethernet or Wi-Fi interfaces were detected; LightNAS will use automatic network discovery."
    return 0
  fi

  local default_dev selected answer
  default_dev="$(ip -4 route show default 2>/dev/null | awk 'NR==1{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
  selected=""
  if [[ "${#devices[@]}" -eq 1 ]]; then
    selected="${devices[0]}"
    echo "Using the only detected management interface: ${selected}"
  else
    local default_index=1 i
    for i in "${!devices[@]}"; do
      [[ "${devices[$i]}" == "${default_dev}" ]] && default_index=$((i+1))
    done
    read -r -p "Choose the LightNAS management interface [${default_index}]: " answer
    answer="${answer:-${default_index}}"
    if [[ "${answer}" =~ ^[0-9]+$ ]] && (( answer >= 1 && answer <= ${#devices[@]} )); then
      selected="${devices[$((answer-1))]}"
    else
      echo "Invalid selection; keeping ${devices[$((default_index-1))]}."
      selected="${devices[$((default_index-1))]}"
    fi
  fi

  printf 'LIGHTNAS_UPLINK_PREFERENCE=%s\n' "${selected}" >"${choice_file}"
  chown root:lightnas "${choice_file}"
  chmod 0640 "${choice_file}"

  # If Wi-Fi was selected and is not connected, allow an interactive fresh
  # install to establish the connection without ever writing the password to
  # the LightNAS configuration files.
  if [[ -d "/sys/class/net/${selected}/wireless" ]] && command -v nmcli >/dev/null 2>&1; then
    if ! nmcli -t -f DEVICE,STATE device status 2>/dev/null | grep -Eq "^${selected}:(connected|connecting)$"; then
      echo
      nmcli device wifi rescan ifname "${selected}" >/dev/null 2>&1 || true
      nmcli -f IN-USE,SSID,SIGNAL,SECURITY device wifi list ifname "${selected}" 2>/dev/null | head -20 || true
      local ssid wifi_password
      read -r -p "Wi-Fi SSID for ${selected} (leave blank to configure later): " ssid
      if [[ -n "${ssid}" ]]; then
        read -r -s -p "Wi-Fi password: " wifi_password
        echo
        nmcli device wifi connect "${ssid}" ifname "${selected}" password "${wifi_password}" >/dev/null
        unset wifi_password
      fi
    fi
  fi
}

select_lightnas_uplink
if [[ ! -e /etc/lightnas/feature-gates.json ]]; then
  cat >/etc/lightnas/feature-gates.json <<'EOF'
{
  "edition": "community-preview",
  "enforce": false,
  "features": {
    "advanced-backups": true,
    "replication": true,
    "multi-node": true,
    "enterprise-storage": true,
    "sso": true,
    "audit-export": true,
    "advanced-analytics": true,
    "priority-support": true,
    "branding": true,
    "gpu-passthrough": true
  }
}
EOF
  chown root:lightnas /etc/lightnas/feature-gates.json
  chmod 0640 /etc/lightnas/feature-gates.json
fi
# Publisher defaults are provisioned only from the same reviewed release source.
# A local operator may override them in license.env or a systemd drop-in.
cc_profile="${LIGHTNAS_CONTROL_CENTER_PROFILE:-${INSTALL_DIRECTORY}/config/control-center.json}"
cc_required=()
[[ "${LIGHTNAS_REQUIRE_CONTROL_CENTER:-0}" != 1 && -z "${LIGHTNAS_CONTROL_CENTER_PROFILE:-}" ]] || cc_required+=(--required)
python3 "${INSTALL_DIRECTORY}/scripts/provision-control-center.py" --profile "$cc_profile" "${cc_required[@]}"
if [[ ! -e /etc/lightnas/license.env ]]; then
  cat >/etc/lightnas/license.env <<'EOF'
# Optional local overrides of publisher Control Center defaults.
# LIGHTNAS_LICENSE_SERVER_URL=https://your-manager/api/v1/license/verify
# LIGHTNAS_LICENSE_PUBLIC_KEY_FILE=/etc/lightnas/license-public.pem
EOF
  chown root:lightnas /etc/lightnas/license.env
  chmod 0640 /etc/lightnas/license.env
fi
if [[ ! -e /etc/lightnas/sms.env ]]; then
  cat >/etc/lightnas/sms.env <<'EOF'
# Central LightNAS SMS verification service.
# These values are provisioned for the appliance by the LightNAS service operator.
# End users do not need Twilio, carrier, or modem credentials.
LIGHTNAS_SMS_GATEWAY_URL=
LIGHTNAS_SMS_GATEWAY_TOKEN=
EOF
  chown root:lightnas /etc/lightnas/sms.env
  chmod 0640 /etc/lightnas/sms.env
fi
for vm_user in libvirt-qemu qemu; do
  if id "$vm_user" >/dev/null 2>&1; then
    # QEMU must be able to traverse the private LightNAS data root before it
    # can reach VM disks/ISOs underneath storage. Do not grant access to state,
    # credentials, or the Files library.
    setfacl -m "u:${vm_user}:--x" "${DATA_DIRECTORY}" || true
    setfacl -m "u:${vm_user}:rwx" "${DATA_DIRECTORY}/storage" "${DATA_DIRECTORY}/storage/local" || true
    setfacl -m "d:u:${vm_user}:rwx" "${DATA_DIRECTORY}/storage" "${DATA_DIRECTORY}/storage/local" || true
  fi
done

RUNTIME_PROVISION_NEEDED=0
if [[ -r /etc/lightnas/network.env ]] && grep -q '^LIGHTNAS_NETWORK_MODE=lxc-nat$' /etc/lightnas/network.env; then
  echo "      Existing private container NAT detected; preserving current guest networks. Migration requires an approved rollback-capable plan."
fi
if [[ "${EXISTING_INSTALL}" == "0" || ! -s "${DATA_DIRECTORY}/runtime-status.txt" || "${LIGHTNAS_REPAIR_RUNTIMES:-0}" == "1" || "${RUNTIME_PROVISION_NEEDED}" == "1" ]]; then
  RUNTIME_PROVISION_NEEDED=1
  echo "      Runtime engines will finish provisioning in the background after the control panel starts."
else
  echo "      Existing runtime configuration detected; skipping slow reprovisioning."
  echo "      Set LIGHTNAS_REPAIR_RUNTIMES=1 to force container/VM/app runtime repair."
fi
[[ -e "${DATA_DIRECTORY}/runtime-status.txt" ]] && chown lightnas:lightnas "${DATA_DIRECTORY}/runtime-status.txt"

chown -R root:root "${INSTALL_DIRECTORY}"

echo "[5/6] Installing the systemd services..."
install -d -m 0755 /run/lightnas
cat >/etc/systemd/system/lightnas-network-bootstrap.service <<EOF
[Unit]
Description=LightNAS automatic host LAN configuration
Wants=network-online.target
After=network-online.target
Before=lightnas-host-agent.service ${SERVICE_NAME}.service

[Service]
Type=oneshot
ExecStart=/bin/bash ${INSTALL_DIRECTORY}/scripts/configure-appliance-network.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

# A root-owned recovery unit runs before NetworkManager comes online.
# It restores pre-change profiles after a reboot or daemon crash so unconfirmed
# changes cannot be mistaken for successfully committed network settings.
cat >/etc/systemd/system/lightnas-network-recovery.service <<EOF
[Unit]
Description=Recover unconfirmed LightNAS network configuration
DefaultDependencies=no
After=local-fs.target
Before=NetworkManager.service lightnas-host-agent.service
RequiresMountsFor=/var/lib/lightnas-network

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 ${INSTALL_DIRECTORY}/scripts/network_checkpoint.py --recover-pending

[Install]
RequiredBy=NetworkManager.service
WantedBy=lightnas-host-agent.service
EOF

cat >/etc/systemd/system/lightnas-host-agent.service <<EOF
[Unit]
Description=LightNAS Privileged Local Host Agent
# Recover any unconfirmed network cutover before running the host agent.
After=local-fs.target lightnas-network-recovery.service
Wants=local-fs.target
Requires=lightnas-network-recovery.service

[Service]
Type=simple
User=root
Group=root
EnvironmentFile=-/etc/lightnas/control-center-defaults.env
EnvironmentFile=-/etc/lightnas/runtime.env
EnvironmentFile=-/etc/lightnas/license.env
Environment=LIGHTNAS_HOST_SOCKET=/run/lightnas/host-agent.sock
ExecStart=/usr/bin/python3 ${INSTALL_DIRECTORY}/scripts/lightnas-host-agent.py
Restart=on-failure
RestartSec=3
MemoryHigh=100M
MemoryMax=128M
TasksMax=512
NoNewPrivileges=false
ProtectHome=false
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

# Independent root-owned storage operation agent; preserve the existing host agent.
install -d -m 0755 /etc/lightnas /etc/exports.d /srv/lightnas
install -d -m 0700 /var/lib/lightnas-storage
if [[ ! -f /etc/lightnas/storage-agent.token ]]; then
  openssl rand -hex 32 > /etc/lightnas/storage-agent.token
fi
chown root:lightnas /etc/lightnas/storage-agent.token
chmod 0640 /etc/lightnas/storage-agent.token
for managed_file in /etc/samba/lightnas-storage-agent.conf /etc/exports.d/lightnas-storage-agent.exports; do
  [[ -e "${managed_file}" ]] || install -m 0600 /dev/null "${managed_file}"
done
python3 - <<'PY_STORAGE_INCLUDE'
from pathlib import Path
import re,shutil
p=Path('/etc/samba/smb.conf');s=p.read_text()
if not re.search(r'^\s*include\s*=\s*/etc/samba/lightnas-storage-agent.conf\s*$',s,re.M|re.I):
    m=re.search(r'^\s*\[global\]\s*$',s,re.M|re.I)
    if not m: raise SystemExit('Samba global section missing; storage-agent include cannot be installed safely.')
    shutil.copy2(p,str(p)+'.storage-agent-backup')
    p.write_text(s[:m.end()]+'\n  include = /etc/samba/lightnas-storage-agent.conf'+s[m.end():])
PY_STORAGE_INCLUDE
testparm --suppress-prompt /etc/samba/smb.conf
# Agent executes approved jobs only; disk initialization stays off by default.
cat >/etc/systemd/system/lightnas-storage-agent.service <<EOF
[Unit]
Description=LightNAS Approved Storage Operation Agent
After=local-fs.target
[Service]
Type=simple
User=root
Group=lightnas
EnvironmentFile=-/etc/lightnas/runtime.env
WorkingDirectory=${INSTALL_DIRECTORY}
ExecStart=${NODE_BINARY} ${INSTALL_DIRECTORY}/src/storage-agent/server.js --agent
Environment=NAS_AGENT_TOKEN_FILE=/etc/lightnas/storage-agent.token
Environment=NAS_AGENT_SOCKET=/run/lightnas-storage/storage.sock
Environment=NAS_JOB_DIR=/var/lib/lightnas-storage
Environment=NAS_DATA_FILE=${DATA_DIRECTORY}/state.json
Environment=NODE_OPTIONS=--max-old-space-size=128
RuntimeDirectory=lightnas-storage
RuntimeDirectoryMode=0750
RuntimeDirectoryPreserve=restart
StateDirectory=lightnas-storage
StateDirectoryMode=0700
UMask=0077
Restart=on-failure
MemoryMax=192M
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/etc/systemd/system /etc/samba /etc/exports.d /var/lib/lightnas-storage /run/lightnas-storage /var/lib/nfs ${DATA_DIRECTORY} -/storage -/mnt -/media -/srv -/data
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF

# The full LightNAS management listener is HTTPS-only on port 3080 for
# BOTH fresh installations and upgrades. A checkout existing on disk is not
# evidence that a customer explicitly chose an insecure HTTP listener.
if [[ "${LIGHTNAS_LOCAL_TLS:-1}" != "1" ]]; then
  echo "LightNAS requires HTTPS on its local IP and port 3080; LIGHTNAS_LOCAL_TLS=0 is unsupported." >&2
  exit 1
fi
LIGHTNAS_LOCAL_TLS=1
# A running HTTP installation must migrate *before* its systemd unit is
# replaced. The existing migration helper validates the IP-specific cert,
# restarts only lightnas.service and restores the old listener on failure.
# If migration cannot be validated, stop rather than reporting success.
if systemctl is-active --quiet "${SERVICE_NAME}.service"; then
  echo "      Checking and migrating existing LightNAS listener to HTTPS on port 3080..."
  if ! bash "${INSTALL_DIRECTORY}/scripts/enable-local-https.sh"; then
    echo "LightNAS cannot safely enable HTTPS on the existing listener. Review the migration output; the installer will not replace its service settings." >&2
    exit 1
  fi
fi
# Pick a free HTTPS management port for fresh installs without disrupting
# existing listeners. Keep upgrades on their established port.
LIGHTNAS_WEB_PORT=3080
if [[ "${EXISTING_INSTALL}" == "0" ]]; then
  LIGHTNAS_WEB_PORT="$(python3 - <<'PY_LIGHTNAS_PORT'
import socket
for port in range(3080, 3101):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(('0.0.0.0', port))
        except OSError:
            continue
        print(port)
        break
else:
    raise SystemExit('No available LightNAS HTTPS port in 3080-3100')
PY_LIGHTNAS_PORT
)" || { echo "No available HTTPS management port; aborting." >&2; exit 1; }
fi
echo "      Selected HTTPS management port: ${LIGHTNAS_WEB_PORT}"
TLS_SERVICE_ENV=""
if [[ "${LIGHTNAS_LOCAL_TLS}" == "1" ]]; then
  management_ip="$(python3 "${INSTALL_DIRECTORY}/scripts/detect-management-ip.py")" || exit 1
  install -d -m 0750 -o root -g lightnas /etc/lightnas/tls
  TLS_CERT=/etc/lightnas/tls/nas.crt
  TLS_KEY=/etc/lightnas/tls/nas.key
  # Never overwrite a certificate that might have been supplied by the
  # operator. Partial key pairs must fail closed rather than regenerate the
  # other half and risk losing a previously trusted appliance identity.
  if [[ -e "${TLS_CERT}" && ! -f "${TLS_CERT}" ]] || [[ -e "${TLS_KEY}" && ! -f "${TLS_KEY}" ]]; then
    echo "LightNAS HTTPS certificate/key path is not a regular file." >&2
    exit 1
  fi
  if [[ -e "${TLS_CERT}" && ! -e "${TLS_KEY}" ]] || [[ ! -e "${TLS_CERT}" && -e "${TLS_KEY}" ]]; then
    echo "Incomplete LightNAS HTTPS certificate/key pair; refusing to overwrite or downgrade to HTTP." >&2
    exit 1
  fi
  if [[ ! -e "${TLS_CERT}" ]]; then
    # Generate each appliance's own certificate in an isolated directory.
    # Failed openssl/install calls must leave neither partial destination file.
    (
      umask 077
      temp_dir="$(mktemp -d /etc/lightnas/tls/.issue.XXXXXX)"
      complete=0
      trap 'if [[ "$complete" -ne 1 ]]; then rm -f -- "${TLS_KEY}" "${TLS_CERT}"; fi; rm -rf -- "$temp_dir"' EXIT
      tls_san="DNS:localhost,IP:127.0.0.1"
      tls_san+=",IP:${management_ip}"
      openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 397 \
        -keyout "$temp_dir/nas.key" -out "$temp_dir/nas.crt" \
        -subj "/CN=LightNAS Local" -addext "subjectAltName=${tls_san}" \
        -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
      install -o root -g lightnas -m 0640 "$temp_dir/nas.key" "${TLS_KEY}"
      install -o root -g lightnas -m 0644 "$temp_dir/nas.crt" "${TLS_CERT}"
      complete=1
    )
  fi
  # The certificate must cover this machine's actual IP, not someone else's
  # static address. Changing DHCP/WSL IP can require certificate rotation.
  openssl x509 -in "${TLS_CERT}" -noout >/dev/null
  openssl pkey -in "${TLS_KEY}" -noout >/dev/null
  for ip in 127.0.0.1 "$management_ip"; do
    if ! openssl x509 -in "${TLS_CERT}" -noout -checkip "$ip" | grep -q 'does match'; then
      echo "LightNAS HTTPS certificate does not cover IP $ip. Renew the certificate instead of falling back to HTTP." >&2
      exit 1
    fi
  done
  chown root:lightnas "${TLS_CERT}" "${TLS_KEY}"
  chmod 0644 "${TLS_CERT}"
  chmod 0640 "${TLS_KEY}"
  runuser -u lightnas -- test -r "${TLS_KEY}" || { echo "LightNAS cannot read its TLS key." >&2; exit 1; }
  TLS_SERVICE_ENV=$'Environment=LIGHTNAS_TLS_CERT_FILE=/etc/lightnas/tls/nas.crt\nEnvironment=LIGHTNAS_TLS_KEY_FILE=/etc/lightnas/tls/nas.key'
fi

cat >/etc/systemd/system/${SERVICE_NAME}.service <<EOF
[Unit]
Description=LightNAS Management Control Plane
Wants=network-online.target lightnas-host-agent.service lightnas-storage-agent.service
After=network-online.target lightnas-host-agent.service lightnas-storage-agent.service

[Service]
Type=simple
User=lightnas
Group=lightnas
WorkingDirectory=${INSTALL_DIRECTORY}
EnvironmentFile=-/etc/lightnas/control-center-defaults.env
EnvironmentFile=-/etc/lightnas/runtime.env
EnvironmentFile=-/etc/lightnas/license.env
EnvironmentFile=-/etc/lightnas/sms.env
Environment=LIGHTNAS_HOST_SOCKET=/run/lightnas/host-agent.sock
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=256
Environment=NAS_HOST=0.0.0.0
Environment=NAS_PORT=${LIGHTNAS_WEB_PORT}
${TLS_SERVICE_ENV}
Environment=NAS_DATA_FILE=${DATA_DIRECTORY}/state.json
ExecStart=${NODE_BINARY} ${INSTALL_DIRECTORY}/src/server.mjs
Restart=on-failure
RestartSec=5
MemoryHigh=300M
MemoryMax=384M
TasksMax=1024
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=false
ProtectSystem=full
# /usr, /boot and /etc stay read-only; explicitly attached NAS mounts remain usable.
ReadWritePaths=${DATA_DIRECTORY}

[Install]
WantedBy=multi-user.target
EOF

install -d -m 0755 /etc/systemd/journald.conf.d
if ! bash "${INSTALL_DIRECTORY}/scripts/prepare-lds-mountpoint.sh"; then
  echo '      LDS: Mount point not prepared; mounts remain unavailable until the directory is verified.' >&2
fi
# Isolate FUSE from the web service's NoNewPrivileges sandbox. Only the
# fixed local host-agent action can start this unit; it is not auto-enabled.
lds_unit_install=ok
if ! bash "${INSTALL_DIRECTORY}/scripts/setup-lds-managed-mount.sh" --install-unit; then
  lds_unit_install=failed
  echo '      LDS: Managed mount unit not installed; check the diagnostic above.' >&2
fi

cat >/etc/systemd/journald.conf.d/lightnas-limits.conf <<'EOF'
[Journal]
SystemMaxUse=128M
RuntimeMaxUse=64M
MaxRetentionSec=7day
EOF

systemctl daemon-reload
systemctl try-restart systemd-journald.service >/dev/null 2>&1 || true
systemctl enable lightnas-network-bootstrap.service
if [[ "${EXISTING_INSTALL}" == "0" || "${LIGHTNAS_REPAIR_NETWORK:-0}" == "1" ]]; then
  echo "      Applying LightNAS network bootstrap..."
  systemctl restart lightnas-network-bootstrap.service || true
else
  echo "      Existing network configuration detected; skipping live network changes during update."
  echo "      Set LIGHTNAS_REPAIR_NETWORK=1 only when an administrator explicitly wants network repair."
fi
systemctl enable lightnas-storage-agent.service
systemctl restart lightnas-storage-agent.service
systemctl enable lightnas-network-recovery.service
systemctl start lightnas-network-recovery.service
systemctl enable lightnas-host-agent.service
systemctl restart lightnas-host-agent.service
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"
# A new instance must be usable immediately: fail loudly if core services
# cannot start rather than incorrectly reporting a completed installation.
for required in lightnas-host-agent.service "${SERVICE_NAME}.service"; do
  if ! systemctl is-active --quiet "$required"; then
    echo "ERROR: $required did not start. Check: journalctl -u $required -n 80" >&2
    exit 1
  fi
done
echo "      LightNAS core services active; first-run setup continuing."

if [[ "${RUNTIME_PROVISION_NEEDED}" == "1" ]]; then
  echo "      Starting container, VM, and App Store provisioning in the background..."
  systemd-run --unit=lightnas-runtime-bootstrap --collect --no-block \
    --property=Type=oneshot \
    --setenv="LIGHTNAS_RUNTIME_STATUS_FILE=${DATA_DIRECTORY}/runtime-status.txt" \
    /bin/bash -lc "bash '${INSTALL_DIRECTORY}/scripts/provision-runtimes.sh'; chown lightnas:lightnas '${DATA_DIRECTORY}/runtime-status.txt' 2>/dev/null || true" \
    >/dev/null
fi

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow ${LIGHTNAS_WEB_PORT}/tcp >/dev/null
fi

# Optional on the base 2 GiB NAS; UI installation uses an approved root job.
case "${LIGHTNAS_KUBERNETES_MODE:-off}" in
  off) ;;
  server|agent)
    kubernetes_request="$(mktemp /etc/lightnas/kubernetes-install.XXXXXX)"
    chmod 0600 "${kubernetes_request}"
    python3 - "${kubernetes_request}" <<'PY_K8S_REQUEST'
import json,os,sys
from pathlib import Path
mode=os.environ['LIGHTNAS_KUBERNETES_MODE']
config={'mode':mode}
if mode=='agent': config.update(server=os.environ.get('LIGHTNAS_KUBERNETES_SERVER',''),token=os.environ.get('LIGHTNAS_KUBERNETES_TOKEN',''))
else: config.update(bindAddress=os.environ.get('LIGHTNAS_KUBERNETES_BIND','0.0.0.0'),clusterCidr=os.environ.get('LIGHTNAS_KUBERNETES_POD_CIDR','10.242.0.0/16'),serviceCidr=os.environ.get('LIGHTNAS_KUBERNETES_SERVICE_CIDR','10.243.0.0/16'))
Path(sys.argv[1]).write_text(json.dumps(config))
PY_K8S_REQUEST
    if ! python3 "${INSTALL_DIRECTORY}/scripts/install-kubernetes.py" "${kubernetes_request}"; then rm -f "${kubernetes_request}"; exit 1; fi
    rm -f "${kubernetes_request}"
    ;;
  *) echo 'LIGHTNAS_KUBERNETES_MODE must be off, server or agent.' >&2; exit 1 ;;
esac

# Check prerequisites, not mount permission or namespace/data health.
report_lds_install_readiness() {
  local unit_state
  if [[ "$LIGHTNAS_ARCH" != amd64 ]]; then
    echo "LDS native mounting is not packaged for $LIGHTNAS_ARCH. This does not prevent using LightNAS."
  elif [[ ! -c /dev/fuse ]]; then
    if command -v systemd-detect-virt >/dev/null && systemd-detect-virt --container --quiet; then
      echo 'LDS native mounting unavailable: the container host has not exposed /dev/fuse.'
    else
      echo 'LDS native mounting unavailable: the running Linux kernel did not provide /dev/fuse.'
    fi
  elif [[ ! -x /usr/bin/fusermount3 ]]; then
    echo 'LDS native mounting unavailable: fusermount3 is missing. Verify the fuse3 package.'
  elif [[ "$lds_client_install" != ok || ! -x /usr/local/bin/lds-mount ]]; then
    echo 'LDS native mount client was not verified by this install. Check the client installation messages above.'
  elif [[ "$lds_unit_install" != ok ]] ||
      ! unit_state="$(systemctl show lightnas-lds-live.service -p LoadState --value 2>/dev/null)" ||
      [[ "$unit_state" != loaded ]]; then
    echo 'LDS managed mount service was not verified by this install. Check the service setup messages above.'
  else
    echo 'LDS mount prerequisites detected. No namespace was initialized and mount permission was not tested.'
  fi
}

echo "[6/6] Verifying LightNAS..."
for attempt in {1..15}; do
  # Never pass -k/--insecure: the installation must prove its own certificate
  # is used and the HTTPS listener actually passes trusted TLS verification.
  if systemctl is-active --quiet "${SERVICE_NAME}.service" && \
     curl --silent --show-error --fail --max-time 5 \
       --cacert /etc/lightnas/tls/nas.crt \
       https://127.0.0.1:${LIGHTNAS_WEB_PORT}/api/status >/dev/null 2>&1; then
    address="$(python3 "${INSTALL_DIRECTORY}/scripts/detect-management-ip.py")" || exit 1
    echo
    echo "LightNAS installation completed. Runtime results:"
    cat "${DATA_DIRECTORY}/runtime-status.txt"
    report_lds_install_readiness
    echo "Open: https://${address:-SERVER-IP}:${LIGHTNAS_WEB_PORT}"
    echo "Import the local certificate into your trusted store to avoid browser warnings."
    exit 0
  fi
  sleep 1
done

echo "LightNAS did not pass its health check." >&2
systemctl status "${SERVICE_NAME}" --no-pager --full >&2 || true
journalctl -u "${SERVICE_NAME}" -n 50 --no-pager >&2 || true
exit 1

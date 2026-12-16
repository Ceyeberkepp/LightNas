#!/usr/bin/env bash
set -Eeuo pipefail

# Build a Debian 13 amd64 LightNAS appliance ISO.
# The Debian installer asks which disk to use; no disk is preselected here.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT="${1:-${REPO_ROOT}/dist/LightNAS-amd64.iso}"
BUILD_DIR="${LIGHTNAS_ISO_BUILD_DIR:-${REPO_ROOT}/.iso-build}"
LIGHTNAS_ISO_CLEAN="${LIGHTNAS_ISO_CLEAN:-1}"
CONTROL_CENTER_PROFILE="$(realpath -m "${LIGHTNAS_CONTROL_CENTER_PROFILE:-${REPO_ROOT}/config/control-center.json}")"

[[ "${EUID}" -eq 0 ]] || {
  echo 'Run as root on a Debian/Ubuntu build machine.' >&2
  exit 1
}

BUILD_PACKAGES=(live-build debootstrap xorriso squashfs-tools rsync dosfstools mtools isolinux syslinux-common grub-pc-bin grub-efi-amd64-bin librsvg2-bin)
missing_build_tools=0
for tool in lb debootstrap xorriso unsquashfs rsvg-convert; do
  command -v "$tool" >/dev/null 2>&1 || missing_build_tools=1
done
if [[ "$missing_build_tools" -eq 1 ]]; then
  echo '=== Installing LightNAS ISO build dependencies ==='
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${BUILD_PACKAGES[@]}"
fi

if [[ -e "${BUILD_DIR}" ]]; then
  if [[ "${LIGHTNAS_ISO_CLEAN}" == "1" ]]; then
    echo "=== Removing previous LightNAS ISO build directory ==="
    rm -rf -- "${BUILD_DIR}"
  else
    echo "Build directory already exists: ${BUILD_DIR}" >&2
    echo "Set LIGHTNAS_ISO_CLEAN=1 to rebuild from a clean generated directory." >&2
    exit 1
  fi
fi

mkdir -p "${BUILD_DIR}" "$(dirname "${OUTPUT}")"
cd "${BUILD_DIR}"

echo "=== Configuring LightNAS Debian 13 live image ==="

lb config \
  --mode debian \
  --distribution trixie \
  --architectures amd64 \
  --binary-image iso-hybrid \
  --bootloaders 'syslinux,grub-efi' \
  --debian-installer false \
  --firmware-binary true \
  --firmware-chroot true \
  --uefi-secure-boot auto \
  --iso-application 'LightNAS' \
  --iso-preparer 'LightNAS ISO Builder' \
  --iso-publisher 'Cyverax LLC' \
  --iso-volume 'LIGHTNAS' \
  --bootappend-live 'boot=live components quiet splash hostname=lightnas' \
  --archive-areas 'main contrib non-free-firmware' \
  --security false \
  --linux-packages linux-image \
  --linux-flavours amd64 \
  --compression xz

# Bootloaders must come from APT-installed Debian packages. This checks
# package ownership for tools and templates; package signatures are verified
# by APT against trusted Debian archive keys.
for binary in /usr/bin/xorriso /usr/bin/grub-mkimage; do
  if [[ -e "$binary" ]]; then
    dpkg-query -S "$binary" >/dev/null || {
      echo "ERROR: Unpackaged boot tool: $binary" >&2
      exit 1
    }
  fi
done

# Brand both BIOS and UEFI boot menus as LightNAS.
# live-build ships known-good bootloader templates for the installed version;
# copy those templates rather than maintaining fragile bootloader configs here.
if [[ -d /usr/share/live/build/bootloaders ]]; then
  rm -rf config/bootloaders
  cp -a /usr/share/live/build/bootloaders config/bootloaders

  # Product-branded BIOS/UEFI splash; keep the lower half clear for menus.
  cat >"${BUILD_DIR}/lightnas-splash.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="640" height="480" viewBox="0 0 640 480">
 <rect width="640" height="480" fill="#07101d"/>
 <rect x="0" y="0" width="640" height="8" fill="#00b83f"/>
 <rect x="34" y="25" width="300" height="72" rx="8" fill="#ffffff"/>
 <image x="40" y="28" width="288" height="66" xlink:href="data:image/png;base64,$(base64 -w0 "${REPO_ROOT}/public/assets/lightnas-logo.png")"/>
 <text x="41" y="128" font-family="DejaVu Sans,sans-serif" font-size="24" font-weight="bold" fill="#f1f7fb">Welcome to LightNAS</text>
 <text x="41" y="153" font-family="DejaVu Sans,sans-serif" font-size="14" fill="#90a3b7">Storage  •  Apps  •  Containers  •  Virtual Machines</text>
 <line x1="40" y1="177" x2="600" y2="177" stroke="#46505a" stroke-width="2"/>
 <text x="42" y="450" font-family="DejaVu Sans,sans-serif" font-size="12" fill="#90a3b7">Debian 13 based   •   BIOS / UEFI   •   Graphics and terminal installation</text>
</svg>
SVG
  rsvg-convert -w 640 -h 480 "${BUILD_DIR}/lightnas-splash.svg" >"${BUILD_DIR}/lightnas-splash.png"

  while IFS= read -r -d '' splash; do
    cp "${BUILD_DIR}/lightnas-splash.png" "${splash%/*}/splash.png"
  done < <(find config/bootloaders -type f \( -name 'splash.svg' -o -name 'splash.png' \) -print0)
  find config/bootloaders -type f -name 'splash.svg' -delete

  while IFS= read -r -d '' menu; do
    sed -i \
      -e 's/Debian GNU\/Linux/LightNAS/g' \
      -e 's/Debian Live/LightNAS Live\/Recovery/g' \
      -e 's/Graphical Debian Installer/Install LightNAS (Graphical)/g' \
      -e 's/Debian Installer/Install LightNAS (Terminal UI)/g' \
      -e 's/Graphical installer/Install LightNAS (Graphical)/g' \
      -e 's/splash\.svg/splash.png/g' \
      "$menu"
  done < <(find config/bootloaders -type f \( -name '*.cfg' -o -name '*.conf' -o -name 'splash.png' \) -print0)

  # Brand Syslinux installer choices by their stable label IDs instead of
  # depending on Debian's human-readable menu wording. Trixie live-build uses
  # labels such as installgui/install while the displayed text can vary
  # between "Install", "Graphical install", or distribution-specific strings.
  while IFS= read -r -d '' cfg; do
    awk '
      /^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)/ {
        installer="gui"; print; next
      }
      /^[[:space:]]*label[[:space:]]+install([[:space:]]|$)/ {
        installer="text"; print; next
      }
      /^[[:space:]]*label[[:space:]]+/ {
        installer=""
      }
      installer=="gui" && /^[[:space:]]*menu[[:space:]]+label[[:space:]]+/ {
        print "  menu label ^Install LightNAS (Graphical)"
        next
      }
      installer=="text" && /^[[:space:]]*menu[[:space:]]+label[[:space:]]+/ {
        print "  menu label Install LightNAS (Terminal UI)"
        next
      }
      { print }
    ' "$cfg" >"${cfg}.tmp"
    mv "${cfg}.tmp" "$cfg"
  done < <(find config/bootloaders -type f -name '*.cfg' -print0)

  # Add Proxmox-style compatibility choices. The normal graphical installer is
  # first, but every machine has an explicit path that does not depend on a
  # modern GPU: VGA-safe framebuffer, ncurses terminal, and serial console.
  while IFS= read -r -d '' cfg; do
    if grep -Eq '^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)' "$cfg"; then
      awk '
        function emit_safe(block, mode,   out,n,i,line) {
          n=split(block,out,"\n")
          for (i=1;i<=n;i++) {
            line=out[i]
            if (mode=="vga" && line ~ /^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)/) {
              sub(/installgui/,"lightnas-vga",line)
            } else if (mode=="serial" && line ~ /^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)/) {
              sub(/installgui/,"lightnas-serial",line)
            } else if (mode=="vga" && line ~ /^[[:space:]]*menu[[:space:]]+label[[:space:]]+/) {
              line="  menu label Install LightNAS (VGA Safe Mode)"
            } else if (mode=="serial" && line ~ /^[[:space:]]*menu[[:space:]]+label[[:space:]]+/) {
              line="  menu label Install LightNAS (Serial Console)"
            } else if (mode=="vga" && line ~ /^[[:space:]]*append[[:space:]]+/) {
              line=line " nomodeset vga=normal video=vesa:off"
            } else if (mode=="serial" && line ~ /^[[:space:]]*append[[:space:]]+/) {
              line=line " DEBIAN_FRONTEND=text console=tty0 console=ttyS0,115200n8"
            }
            if (line !~ /^[[:space:]]*menu[[:space:]]+default[[:space:]]*$/) print line
          }
        }
        BEGIN { capture=0; block="" }
        /^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)/ { capture=1; block=$0 "\n"; print; next }
        capture && /^[[:space:]]*label[[:space:]]+/ {
          emit_safe(block,"vga")
          emit_safe(block,"serial")
          capture=0; block=""
          print
          next
        }
        capture { block=block $0 "\n"; print; next }
        { print }
        END {
          if (capture) {
            emit_safe(block,"vga")
            emit_safe(block,"serial")
          }
        }
      ' "$cfg" >"${cfg}.tmp"
      mv "${cfg}.tmp" "$cfg"
    fi
  done < <(find config/bootloaders -type f -name '*.cfg' -print0)

  # Add conservative graphics options to the dedicated VGA-safe entry and keep
  # terminal/serial modes independent of X, Wayland, VESA, VirtIO, VMware,
  # VirtualBox VMSVGA/VBoxVGA, or physical GPU drivers.
  while IFS= read -r -d '' grubcfg; do
    if grep -q 'Install LightNAS (Graphical)' "$grubcfg"; then
      # Rename Debian text installer consistently in GRUB menus.
      sed -i 's/Install LightNAS (Text fallback)/Install LightNAS (Terminal UI)/g' "$grubcfg"
    fi
  done < <(find config/bootloaders -type f \( -name 'grub.cfg' -o -name 'grub*.cfg' \) -print0)

  # Make the graphical installer the default BIOS/Syslinux choice instead of
  # silently entering the Debian live session. Live/Recovery remains in the
  # menu for troubleshooting.
  while IFS= read -r -d '' cfg; do
    if grep -Eq '^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)' "$cfg"; then
      sed -i '/^[[:space:]]*menu[[:space:]]\+default[[:space:]]*$/d' "$cfg"
      awk '
        { print }
        /^[[:space:]]*label[[:space:]]+installgui([[:space:]]|$)/ { print "  menu default" }
      ' "$cfg" >"${cfg}.tmp"
      mv "${cfg}.tmp" "$cfg"
    fi
  done < <(find config/bootloaders -type f -name '*.cfg' -print0)

  # GRUB/UEFI gets the same compatibility choices as BIOS/Syslinux. Derive
  # kernel/initrd commands from the existing graphical installer entry so this
  # remains compatible with future Debian live-build path changes.
  while IFS= read -r -d '' grubcfg; do
    if grep -q 'Install LightNAS (Graphical)' "$grubcfg"; then
      linux_line="$(awk '
        /menuentry .*Install LightNAS \(Graphical\)/ { inentry=1; next }
        inentry && /^[[:space:]]*(linux|linuxefi)[[:space:]]+/ { print; exit }
      ' "$grubcfg")"
      initrd_line="$(awk '
        /menuentry .*Install LightNAS \(Graphical\)/ { inentry=1; next }
        inentry && /^[[:space:]]*(initrd|initrdefi)[[:space:]]+/ { print; exit }
      ' "$grubcfg")"

      if [[ -n "$linux_line" && -n "$initrd_line" ]] && ! grep -q 'Install LightNAS (VGA Safe Mode)' "$grubcfg"; then
        {
          printf '\nmenuentry "Install LightNAS (VGA Safe Mode)" {\n'
          printf '%s nomodeset vga=normal video=vesa:off\n' "$linux_line"
          printf '%s\n' "$initrd_line"
          printf '}\n'
          printf '\nmenuentry "Install LightNAS (Serial Console)" {\n'
          printf '%s DEBIAN_FRONTEND=text console=tty0 console=ttyS0,115200n8\n' "$linux_line"
          printf '%s\n' "$initrd_line"
          printf '}\n'
        } >>"$grubcfg"
      fi

      if grep -q '^set default=' "$grubcfg"; then
        sed -i 's/^set default=.*/set default="Install LightNAS (Graphical)"/' "$grubcfg"
      else
        sed -i '1iset default="Install LightNAS (Graphical)"' "$grubcfg"
      fi
      if grep -q '^set timeout=' "$grubcfg"; then
        sed -i 's/^set timeout=.*/set timeout=10/' "$grubcfg"
      else
        sed -i '2iset timeout=10' "$grubcfg"
      fi
    fi
  done < <(find config/bootloaders -type f \( -name 'grub.cfg' -o -name 'grub*.cfg' \) -print0)
fi

# Apply branding to the generated GRUB menus at binary-build time: the
# GRUB tree from live-build can be regenerated after config/bootloaders is
# copied, so modifying templates alone does not change the actual ISO menu.
mkdir -p config/hooks/live
cat >config/hooks/live/0980-lightnas-grub-branding.hook.binary <<'GRUB_BRAND'
#!/bin/sh
set -eu
find binary -type f \( -name 'grub.cfg' -o -name 'loopback.cfg' \) | while IFS= read -r cfg; do
  sed -i \
    -e 's/Debian GNU\/Linux 13 (trixie)/LightNAS/g' \
    -e 's/Debian GNU\/Linux/LightNAS/g' \
    -e 's/Live system (amd64)/LightNAS Live (amd64)/g' \
    -e 's/Start installer with speech synthesis/Install LightNAS (Accessible)/g' \
    -e 's/Start installer/Install LightNAS/g' \
    "$cfg"
done
GRUB_BRAND
chmod 0755 config/hooks/live/0980-lightnas-grub-branding.hook.binary

mkdir -p \
  config/package-lists \
  config/binary_debian-installer \
  config/includes.chroot/opt/lightnas \
  config/includes.chroot/etc/systemd/system/multi-user.target.wants \
  config/includes.chroot/etc/apt/sources.list.d \
  config/includes.chroot/etc/modules-load.d \
  config/hooks/live

echo \
  'deb http://security.debian.org/debian-security trixie-security main contrib non-free-firmware' \
  >config/includes.chroot/etc/apt/sources.list.d/debian-security.list

#
# LightNAS base packages.
#
# IMPORTANT:
# linux-headers-amd64 + dkms + zfs-dkms are included so the ZFS module is
# compiled for the kernel that is actually installed inside the LightNAS ISO.
#
cat >config/package-lists/lightnas.list.chroot <<'EOF'
ca-certificates
openssl
curl
gnupg
git
systemd
openssh-server
sudo
util-linux
python3
ffmpeg
imagemagick
qrencode
acl
novnc
iproute2
nftables
ufw
smartmontools
parted
gdisk
dosfstools
e2fsprogs
rsync
grub-pc-bin
grub-efi-amd64-bin
# Hardware inventory for bare metal and hypervisors.
pciutils
usbutils
lshw
ethtool
dmidecode
hwinfo
# Kernel-matched firmware for common wired/Wi-Fi NICs and graphics.
# These packages are installed in the LIVE root as well as the installed OS.
firmware-linux
firmware-misc-nonfree
firmware-realtek
firmware-iwlwifi
firmware-atheros
firmware-brcm80211
firmware-mediatek
firmware-amd-graphics
firmware-intel-graphics
firmware-sof-signed
wireless-regdb
xserver-xorg
xserver-xorg-video-all
xserver-xorg-video-vesa
xserver-xorg-video-fbdev
xserver-xorg-video-vmware
xserver-xorg-video-qxl
xserver-xorg-video-dummy
libgl1-mesa-dri
xserver-xorg-input-all
xserver-xorg-input-libinput
xserver-xorg-input-evdev
xinput
libinput-tools
usbutils
fbset
xinit
xauth
lightdm
openbox
chromium
dbus-x11
x11-xserver-utils
fonts-dejavu-core
plymouth
plymouth-themes

lxc
lxc-templates
lxcfs
uidmap
bridge-utils
debootstrap
debian-archive-keyring
zstd

qemu-system-x86
qemu-utils
libvirt-daemon-system
libvirt-clients
virtinst
ovmf

dnsmasq-base
network-manager
python3-tk
whiptail
iw
rfkill
wpasupplicant

linux-headers-amd64
dkms
zfs-dkms
zfs-initramfs
zfsutils-linux

# Preinstall the App Store engine and RAW helper so first boot does not wait
# for package downloads before the LightNAS control center becomes useful.
docker.io
libraw-bin
EOF

# Keep hardware input modules loaded in both the installed appliance and
# graphical live environment; Debian Installer initrd has its own input stack.
mkdir -p config/includes.chroot/etc/modules-load.d
cat >config/includes.chroot/etc/modules-load.d/lightnas-input.conf <<'INPUT'
usbhid
hid_generic
INPUT

#
# Make ZFS available for normal LightNAS boots.
#
echo 'zfs' >config/includes.chroot/etc/modules-load.d/zfs.conf

#
# Include LightNAS application code.
#
cp -a \
  "${REPO_ROOT}/src" \
  "${REPO_ROOT}/public" \
  "${REPO_ROOT}/scripts" \
  "${REPO_ROOT}/package.json" \
  config/includes.chroot/opt/lightnas/

# Stage only public trust anchors, not a license receipt, private key or identity.
cc_required=()
[[ "${LIGHTNAS_REQUIRE_CONTROL_CENTER:-0}" != 1 && -z "${LIGHTNAS_CONTROL_CENTER_PROFILE:-}" ]] || cc_required+=(--required)
python3 "${REPO_ROOT}/scripts/provision-control-center.py" --profile "$CONTROL_CENTER_PROFILE" \
  --target "$PWD/config/includes.chroot" "${cc_required[@]}"
# Include the local troubleshooting guides with the offline appliance.
mkdir -p config/includes.chroot/opt/lightnas/docs/kb
cp -a "${REPO_ROOT}/docs/kb/lightnas" config/includes.chroot/opt/lightnas/docs/kb/

if [[ -f "${REPO_ROOT}/package-lock.json" ]]; then
  cp "${REPO_ROOT}/package-lock.json" config/includes.chroot/opt/lightnas/
fi

# Native LightNAS installer is launched only on booted installation media.
# The installed system has /etc/lightnas-installed and will not run this unit.
mkdir -p config/includes.chroot/etc/systemd/system/multi-user.target.wants
cat >config/includes.chroot/etc/systemd/system/lightnas-native-installer.service <<'NATIVE_SERVICE'
[Unit]
Description=LightNAS native ISO installation wizard
After=systemd-udev-settle.service NetworkManager.service
ConditionPathExists=!/etc/lightnas-installed
ConditionKernelCommandLine=lightnas.installer=1
Conflicts=getty@tty1.service
Before=lightnas.service
[Service]
Type=idle
ExecStart=/bin/bash /opt/lightnas/scripts/lightnas-native-wizard.sh
StandardInput=tty
StandardOutput=tty
StandardError=tty
TTYPath=/dev/tty1
TTYReset=yes
TTYVHangup=yes
Restart=no
[Install]
WantedBy=multi-user.target
NATIVE_SERVICE
ln -s ../lightnas-native-installer.service config/includes.chroot/etc/systemd/system/multi-user.target.wants/lightnas-native-installer.service

# Console setup is opt-in and does not block automated boot.
# The helper and wizard are packaged with the main LightNAS scripts tree.
# Operators may run: sudo bash /opt/lightnas/scripts/lightnas-network-wizard.sh

# Include an operator-launched graphical network setup application. The icon
# launches on the local graphical console and never changes settings silently.
mkdir -p config/includes.chroot/usr/share/applications
cat >config/includes.chroot/usr/share/applications/lightnas-network-setup.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=LightNAS Network Setup
Comment=Discover network adapters, DHCP, gateway and DNS settings
Exec=python3 /opt/lightnas/scripts/lightnas-network-gui.py
Terminal=false
Categories=System;Settings;
Icon=network-wired
DESKTOP
cat >config/includes.chroot/usr/share/applications/lightnas-installer.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Install LightNAS
Comment=Review hardware and start graphical LightNAS installation
Exec=python3 /opt/lightnas/scripts/lightnas-install-hub.py
Terminal=false
Categories=System;Settings;
Icon=drive-harddisk
DESKTOP

#
# First-boot host network bootstrap.
#
# Do not rely on network-online.target alone: a fresh Debian live/install image
# can reach that target with a detected Ethernet NIC but no active DHCP
# connection profile. LightNAS explicitly acquires the host LAN before guest
# runtime initialization.
#
cat >config/includes.chroot/etc/systemd/system/lightnas-network-bootstrap.service <<'EOF'
[Unit]
Description=Bring up the LightNAS appliance LAN
Wants=NetworkManager.service
After=NetworkManager.service
Before=lightnas-runtime-init.service lightnas-host-agent.service lightnas.service

[Service]
Type=oneshot
# A missing DHCP lease or unsupported wireless adapter must not block local UI.
# Persist diagnostics; retry after operators configure networking.
ExecStart=/usr/local/sbin/lightnas-network-boot
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

mkdir -p config/includes.chroot/usr/local/sbin
cat >config/includes.chroot/usr/local/sbin/lightnas-network-boot <<'NETWORK_BOOT'
#!/bin/bash
set -u
mkdir -p /var/log/lightnas
if /bin/bash /opt/lightnas/scripts/configure-appliance-network.sh >>/var/log/lightnas/network-bootstrap.log 2>&1; then
  exit 0
fi
echo "LightNAS: network not configured; local setup remains available." >&2
echo "Review /var/log/lightnas/network-bootstrap.log and launch network setup." >&2
exit 0
NETWORK_BOOT
chmod 0755 config/includes.chroot/usr/local/sbin/lightnas-network-boot

#
# Runtime initialization service
#
cat >config/includes.chroot/etc/systemd/system/lightnas-runtime-init.service <<'EOF'
[Unit]
Description=Initialize LightNAS native runtime engines
Wants=lightnas-network-bootstrap.service
After=lightnas-network-bootstrap.service

[Service]
Type=oneshot
EnvironmentFile=-/etc/lightnas/runtime.env
Environment=LIGHTNAS_RUNTIME_STATUS_FILE=/var/lib/lightnas/runtime-status.txt
ExecStart=/bin/bash /opt/lightnas/scripts/provision-runtimes.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

#
# Privileged host agent
#
cat >config/includes.chroot/etc/systemd/system/lightnas-host-agent.service <<'EOF'
[Unit]
Description=LightNAS Privileged Local Host Agent
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=root
Group=root
EnvironmentFile=-/etc/lightnas/control-center-defaults.env
EnvironmentFile=-/etc/lightnas/runtime.env
EnvironmentFile=-/etc/lightnas/license.env
Environment=LIGHTNAS_HOST_SOCKET=/run/lightnas/host-agent.sock
ExecStart=/usr/bin/python3 /opt/lightnas/scripts/lightnas-host-agent.py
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

#
# LightNAS management service
#
cat >config/includes.chroot/etc/systemd/system/lightnas.service <<'EOF'
[Unit]
Description=LightNAS Management Control Plane
Wants=network-online.target lightnas-host-agent.service lightnas-runtime-init.service
After=network-online.target lightnas-host-agent.service

[Service]
User=lightnas
Group=lightnas
WorkingDirectory=/opt/lightnas
EnvironmentFile=-/etc/lightnas/control-center-defaults.env
EnvironmentFile=-/etc/lightnas/runtime.env
EnvironmentFile=-/etc/lightnas/license.env
Environment=LIGHTNAS_HOST_SOCKET=/run/lightnas/host-agent.sock
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=256
Environment=NAS_HOST=0.0.0.0
Environment=NAS_PORT=3080
Environment=NAS_DATA_FILE=/var/lib/lightnas/state.json
ExecStart=/usr/bin/node /opt/lightnas/src/server.mjs
Restart=on-failure
RestartSec=5
MemoryHigh=300M
MemoryMax=384M
TasksMax=1024
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=false
ProtectSystem=full
ReadWritePaths=/var/lib/lightnas

[Install]
WantedBy=multi-user.target
EOF

ln -s ../lightnas-network-bootstrap.service \
  config/includes.chroot/etc/systemd/system/multi-user.target.wants/lightnas-network-bootstrap.service

ln -s ../lightnas-runtime-init.service \
  config/includes.chroot/etc/systemd/system/multi-user.target.wants/lightnas-runtime-init.service

ln -s ../lightnas-host-agent.service \
  config/includes.chroot/etc/systemd/system/multi-user.target.wants/lightnas-host-agent.service

ln -s ../lightnas.service \
  config/includes.chroot/etc/systemd/system/multi-user.target.wants/lightnas.service

#
# LightNAS chroot configuration.
#
cat >config/hooks/live/0100-lightnas.hook.chroot <<'EOF'
#!/bin/bash
set -Eeuo pipefail

echo "=== LightNAS chroot configuration ==="

export DEBIAN_FRONTEND=noninteractive

install -d -m 0755 \
  /etc/apt/keyrings \
  /etc/lightnas \
  /run/lightnas \
  /etc/systemd/journald.conf.d

cat >/etc/systemd/journald.conf.d/lightnas-limits.conf <<'JOURNAL'
[Journal]
SystemMaxUse=128M
RuntimeMaxUse=64M
MaxRetentionSec=7day
JOURNAL

#
# Node.js 22
#
# The ISO is amd64; use the same native runtime installer as one-click installs.
LIGHTNAS_ARCH=amd64 bash /opt/lightnas/scripts/install-node-runtime.sh
if apt-cache policy libraw-bin 2>/dev/null | awk '/Candidate:/{exit $2=="(none)" || $2==""}'; then
  apt-get install -y libraw-bin || true
fi

# Install guest display/integration helpers when the Debian repository exposes
# them. These are optional so the same ISO build remains portable.
for guest_pkg in qemu-guest-agent spice-vdagent open-vm-tools open-vm-tools-desktop virtualbox-guest-x11; do
  candidate="$(apt-cache policy "$guest_pkg" 2>/dev/null | awk '/Candidate:/{print $2; exit}')"
  if [[ -n "$candidate" && "$candidate" != "(none)" ]]; then
    apt-get install -y "$guest_pkg" || true
  fi
done

# Debian images do not need the ubuntu-keyring package to build LightNAS, but
# debootstrap must still be able to verify Ubuntu system-container releases.
ubuntu_candidate="$(apt-cache policy ubuntu-keyring 2>/dev/null | awk '/Candidate:/{print $2; exit}')"
if [[ -n "$ubuntu_candidate" && "$ubuntu_candidate" != "(none)" ]]; then
  apt-get install -y ubuntu-keyring
else
  echo 'WARNING: Ubuntu container templates remain unavailable until an authenticated Ubuntu archive keyring is installed.' >&2
  echo 'The Debian appliance build can continue; no unverified signing key is downloaded.' >&2
fi

#
# LightNAS service account
#
if ! id lightnas >/dev/null 2>&1; then
  useradd \
    --system \
    --home-dir /var/lib/lightnas \
    --shell /usr/sbin/nologin \
    lightnas
fi

for group in libvirt kvm; do
  if getent group "$group" >/dev/null 2>&1; then
    usermod -aG "$group" lightnas
  fi
done

#
# Local graphical LightNAS control center.
# This is deliberately a tiny kiosk session, not a general-purpose desktop.
# If a machine has no usable display adapter the web interface still runs on
# port 3080 and the remaining TTYs provide a text fallback.
#
if ! id lightnas-ui >/dev/null 2>&1; then
  useradd --create-home --home-dir /var/lib/lightnas-ui --shell /bin/bash lightnas-ui
fi
install -d -o lightnas-ui -g lightnas-ui -m 0700 /var/lib/lightnas-ui/.config/openbox
install -d -m 0755 /usr/share/lightnas
install -m 0644 /opt/lightnas/public/assets/lightnas-logo.png /usr/share/lightnas/lightnas-logo.png
cat >/usr/share/lightnas/kiosk-start.html <<'KIOSK_HTML'
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LightNAS</title>
<style>
  html,body{margin:0;width:100%;height:100%;background:#15191d;color:#f4fbff;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  body{display:grid;place-items:center}
  main{text-align:center;max-width:680px;padding:32px}
  h1{font-size:52px;margin:0 0 10px}
  p{color:#a3abb3;font-size:18px;margin:8px 0}
  .dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:#00b83f;margin-right:8px;animation:pulse 1.1s infinite alternate}
  @keyframes pulse{from{opacity:.35}to{opacity:1}}
  small{display:block;color:#a3abb3;margin-top:20px}
</style>
</head>
<body>
<main>
  <img src="lightnas-logo.png" alt="LightNAS" style="width:min(420px,80vw);background:#fff;border-radius:12px;padding:12px;margin-bottom:20px">
  <p style="color:#00b83f;font-weight:600">Storage · Apps · Containers · Virtual Machines</p>
  <p><span class="dot"></span>Starting the local control center…</p>
  <p id="status">Waiting for LightNAS services.</p>
  <small>Web access will remain available at http://&lt;this-system-IP&gt;:3080</small>
</main>
<script>
(async function poll(){
  try{
    const response = await fetch('http://127.0.0.1:3080/api/status',{cache:'no-store'});
    if (response.ok) { location.replace('http://127.0.0.1:3080/'); return; }
  }catch{}
  document.getElementById('status').textContent='Services are still starting. This screen will update automatically.';
  setTimeout(poll,1000);
})();
</script>
</body>
</html>
KIOSK_HTML

cat >/usr/local/bin/lightnas-kiosk <<'KIOSK'
#!/bin/bash
set -Eeuo pipefail

xset -dpms >/dev/null 2>&1 || true
xset s off >/dev/null 2>&1 || true
xset s noblank >/dev/null 2>&1 || true

flags=(
  --ozone-platform=x11
  --kiosk
  --no-first-run
  --no-default-browser-check
  --disable-session-crashed-bubble
  --disable-features=TranslateUI
  --disable-dev-shm-usage
  --password-store=basic
  --disable-pinch
)

virt="$(systemd-detect-virt 2>/dev/null || true)"
case "$virt" in
  oracle|virtualbox)
    # VirtualBox can expose an X display while Chromium GPU compositing renders
    # only a black surface. Force software rendering in that environment.
    flags+=(--disable-gpu --disable-gpu-compositing)
    ;;
esac

# Chromium needs an XDG runtime directory even when launched without LightDM.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if [[ ! -d "$XDG_RUNTIME_DIR" ]]; then
  install -d -m 0700 -o "$(id -u)" -g "$(id -g)" "$XDG_RUNTIME_DIR"
fi

exec chromium "${flags[@]}" file:///usr/share/lightnas/kiosk-start.html
KIOSK
chmod 0755 /usr/local/bin/lightnas-kiosk

cat >/usr/local/bin/lightnas-xsession <<'XSESSION'
#!/bin/bash
set -Eeuo pipefail

export DISPLAY="${DISPLAY:-:0}"
xsetroot -solid '#15191d' >/dev/null 2>&1 || true
xset -dpms >/dev/null 2>&1 || true
xset s off >/dev/null 2>&1 || true
xset s noblank >/dev/null 2>&1 || true
xhost +SI:localuser:lightnas-ui >/dev/null 2>&1 || true

runuser -u lightnas-ui -- env \
  HOME=/var/lib/lightnas-ui \
  USER=lightnas-ui \
  LOGNAME=lightnas-ui \
  DISPLAY="${DISPLAY}" \
  XDG_SESSION_TYPE=x11 \
  openbox >/var/log/lightnas-openbox.log 2>&1 &

# Launch Chromium directly so the appliance never depends on Openbox autostart.
# If the browser exits, this script exits and systemd restarts the entire
# display session.
exec runuser -u lightnas-ui -- env \
  HOME=/var/lib/lightnas-ui \
  USER=lightnas-ui \
  LOGNAME=lightnas-ui \
  DISPLAY="${DISPLAY}" \
  XDG_SESSION_TYPE=x11 \
  /usr/local/bin/lightnas-kiosk
XSESSION
chmod 0755 /usr/local/bin/lightnas-xsession

# LightNAS is an appliance, not a Debian desktop. Start the local control center
# directly on VT7 so boot can never fall through to a Debian/LightDM login screen.
cat >/usr/local/sbin/lightnas-display-console <<'DISPLAY_CONSOLE'
#!/bin/bash
set -Eeuo pipefail

mkdir -p /var/log
printf '%s LightNAS display console starting\n' "$(date -Is)" >>/var/log/lightnas-display.log

# Give udev/DRM a short moment to settle on VMs and older physical GPUs.
udevadm settle --timeout=8 >/dev/null 2>&1 || true
# VirtualBox exposes VMSVGA through vmwgfx; DRM initialization may succeed
# without yielding a functional X display. Prefer the userspace modesetting
# driver first, and leave normal hardware/VMware configurations untouched.
virt="$(systemd-detect-virt 2>/dev/null || true)"
if [[ "$virt" == oracle || "$virt" == virtualbox ]]; then
  mkdir -p /etc/X11/xorg.conf.d
  cat >/etc/X11/xorg.conf.d/90-lightnas-virtualbox.conf <<'VBOX_XORG'
Section "Device"
    Identifier "LightNAS VirtualBox Graphics"
    Driver "modesetting"
    Option "AccelMethod" "none"
EndSection
VBOX_XORG
  export LIBGL_ALWAYS_SOFTWARE=1
fi
sleep 1

# xinit must own a real VT. Redirecting stdout through a shell is not enough
# unless systemd also supplies a controlling terminal (see the service below).
exec /usr/bin/xinit /usr/local/bin/lightnas-xsession -- :0 vt7 -keeptty -nolisten tcp \
  >>/var/log/lightnas-display.log 2>&1
DISPLAY_CONSOLE
chmod 0755 /usr/local/sbin/lightnas-display-console

cat >/etc/systemd/system/lightnas-display-console.service <<'DISPLAY_UNIT'
[Unit]
Description=LightNAS local graphical control center
After=systemd-user-sessions.service lightnas.service
Wants=lightnas.service
# Appliance kiosk must never compete for graphics/input with live installer.
ConditionKernelCommandLine=!lightnas.installer=1
Conflicts=display-manager.service lightdm.service getty@tty7.service
After=systemd-logind.service
Wants=systemd-logind.service
StartLimitIntervalSec=0

[Service]
Type=simple
User=root
TTYPath=/dev/tty7
TTYReset=yes
TTYVHangup=yes
TTYVTDisallocate=yes
StandardInput=tty
StandardOutput=journal
StandardError=journal
ExecStart=/usr/local/sbin/lightnas-display-console
Restart=always
RestartSec=2

[Install]
WantedBy=graphical.target
DISPLAY_UNIT

cat >/etc/systemd/system/lightnas-console-status.service <<'CONSOLE_STATUS'
[Unit]
Description=LightNAS console fallback status
After=lightnas.service
Wants=lightnas.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'printf "\nLightNAS control center\nWeb: http://<this-system-IP>:3080\nIf the graphical console is unavailable, press Ctrl+Alt+F1 and inspect: journalctl -u lightnas-display-console -b\n\n" >/dev/tty1'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
CONSOLE_STATUS
systemctl disable lightnas-console-status.service >/dev/null 2>&1 || true

cat >/var/lib/lightnas-ui/.config/openbox/autostart <<'AUTOSTART'
# LightNAS launches Chromium directly from lightnas-xsession.
AUTOSTART
chown lightnas-ui:lightnas-ui /var/lib/lightnas-ui/.config/openbox/autostart

# Keep LightDM installed only as an emergency package dependency. It must not
# own the display or expose a generic Debian login screen on the appliance.
systemctl disable lightdm.service >/dev/null 2>&1 || true
systemctl mask lightdm.service >/dev/null 2>&1 || true
systemctl disable lightnas-display-console.service >/dev/null 2>&1 || true

cat >/etc/issue <<'ISSUE'
LightNAS 1.0
Private cloud storage appliance · Debian 13 base
Console login is available on tty1
Web control center: https://<this-system-IP>:3080

ISSUE
cp /etc/issue /etc/issue.net

# Keep Debian compatibility for package/tool detection while making the
# appliance identify itself as LightNAS in the console and desktop.
if [[ -f /etc/os-release ]]; then
  sed -i     -e 's/^NAME=.*/NAME="LightNAS"/'     -e 's/^PRETTY_NAME=.*/PRETTY_NAME="LightNAS 1.0 (Debian 13)"/'     /etc/os-release
fi
printf '%s\n' 'LightNAS 1.0' 'Storage · Apps · Containers · Virtual Machines' >/etc/motd

# Branded Plymouth boot splash.
install -d -m 0755 /usr/share/plymouth/themes/lightnas
cat >/usr/share/plymouth/themes/lightnas/lightnas.plymouth <<'PLYMOUTH'
[Plymouth Theme]
Name=LightNAS
Description=LightNAS appliance boot splash
ModuleName=script

[script]
ImageDir=/usr/share/plymouth/themes/lightnas
ScriptFile=/usr/share/plymouth/themes/lightnas/lightnas.script
PLYMOUTH
cat >/usr/share/plymouth/themes/lightnas/lightnas.script <<'PLYMOUTH_SCRIPT'
Window.SetBackgroundTopColor(0.082, 0.098, 0.114);
Window.SetBackgroundBottomColor(0.082, 0.098, 0.114);
title = Image.Text("LightNAS", 0.94, 0.98, 1.0);
subtitle = Image.Text("Storage  •  Apps  •  Containers  •  Virtual Machines", 0.0, 0.722, 0.247);
ts = Sprite(title);
ss = Sprite(subtitle);
ts.SetX(Window.GetWidth()/2 - title.GetWidth()/2);
ts.SetY(Window.GetHeight()/2 - 55);
ss.SetX(Window.GetWidth()/2 - subtitle.GetWidth()/2);
ss.SetY(Window.GetHeight()/2 + 10);
PLYMOUTH_SCRIPT
plymouth-set-default-theme lightnas || true

systemctl disable lightdm.service >/dev/null 2>&1 || true
systemctl mask lightdm.service >/dev/null 2>&1 || true
systemctl disable lightnas-display-console.service >/dev/null 2>&1 || true
systemctl set-default multi-user.target >/dev/null 2>&1 || true

# Reserve VT7 for the LightNAS graphical appliance. The console is managed by
# the dedicated service; no automatic tty1 login is necessary or permitted.
install -d -m 0755 /etc/systemd/system/getty@tty1.service.d
cat >/etc/systemd/system/getty@tty1.service.d/lightnas-no-autologin.conf <<'GETTY'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --noclear %I $TERM
GETTY

# Collect service failures without blocking access to the control plane.
cat >/usr/local/sbin/lightnas-boot-diagnostics <<'DIAGNOSTICS'
#!/bin/bash
set -u
install -d -m 0755 /var/log/lightnas
{
  date -Is
  systemctl --no-pager --failed || true
  for unit in lightnas.service lightnas-display-console.service docker.service; do
    echo "===== ${unit} ====="
    systemctl --no-pager status "$unit" || true
    journalctl -b -u "$unit" --no-pager -n 80 || true
  done
} > /var/log/lightnas/boot-diagnostics.log 2>&1
DIAGNOSTICS
chmod 0755 /usr/local/sbin/lightnas-boot-diagnostics
cat >/etc/systemd/system/lightnas-boot-diagnostics.service <<'DIAGNOSTICS_UNIT'
[Unit]
Description=Record LightNAS boot service diagnostics
After=lightnas.service lightnas-display-console.service docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/lightnas-boot-diagnostics
[Install]
WantedBy=multi-user.target
DIAGNOSTICS_UNIT
systemctl enable lightnas-boot-diagnostics.service >/dev/null 2>&1 || true

#
# LightNAS data locations
#
install -d \
  -o lightnas \
  -g lightnas \
  -m 0700 \
  /var/lib/lightnas \
  /var/lib/lightnas/files

install -d \
  -o lightnas \
  -g lightnas \
  -m 0770 \
  /var/lib/lightnas/storage \
  /var/lib/lightnas/storage/local

for vm_user in libvirt-qemu qemu; do
  if id "$vm_user" >/dev/null 2>&1; then
    setfacl -m "u:${vm_user}:rwx" \
      /var/lib/lightnas/storage \
      /var/lib/lightnas/storage/local || true

    setfacl -m "d:u:${vm_user}:rwx" \
      /var/lib/lightnas/storage \
      /var/lib/lightnas/storage/local || true
  fi
done

install -m 0600 /dev/null /etc/lightnas/runtime.env

#
# Install application dependencies.
#
if [[ -f /opt/lightnas/package-lock.json ]]; then
  npm --prefix /opt/lightnas ci --omit=dev --no-audit --no-fund --prefer-offline
else
  npm --prefix /opt/lightnas install --omit=dev --no-audit --no-fund --prefer-offline
fi

#
# ------------------------------------------------------------
# ZFS VALIDATION
# ------------------------------------------------------------
#
# Debian live-build can fetch a newer linux-image during the binary stage.
# Build the ZFS module against the currently installed kernel/headers in the
# live root *before* squashfs is created, never against an orphaned old kernel.
# BEGIN LIGHTNAS BUILD-ONLY KERNEL SELECTION
normalize_live_boot_kernel() {
  local boot_dir="$1" modules_dir="$2" dependency selected image release owner expected meta headers status
  local -a obsolete=()
  meta="$(dpkg-query -W -f='${Depends}' linux-image-amd64)" || return 1
  dependency="$(grep -oE 'linux-image-[0-9][A-Za-z0-9.+~-]*-amd64' <<<"$meta" | sort -u)" || return 1
  [[ "$dependency" =~ ^linux-image-[0-9][A-Za-z0-9.+~-]*-amd64$ ]] || return 1
  selected="${dependency#linux-image-}"
  [[ -s "$boot_dir/vmlinuz-$selected" && -d "$modules_dir/$selected" ]] || {
    echo "ERROR: Debian kernel metapackage has no matching boot image/modules: $selected" >&2
    return 1
  }
  for image in "$boot_dir"/vmlinuz-*; do
    [[ -f "$image" ]] || continue
    release="${image##*/vmlinuz-}"
    [[ "$release" == "$selected" ]] && continue
    expected="linux-image-$release"
    [[ "$expected" =~ ^linux-image-[0-9][A-Za-z0-9.+~-]*-amd64$ ]] || return 1
    owner="$(dpkg-query -S "$image")" || return 1
    [[ "$owner" == "$expected: $image" || "$owner" == "$expected:amd64: $image" ]] || return 1
    # The matching old headers can depend on the signed OR unsigned old
    # image. Remove those exact headers first so cleanup cannot pull in
    # their unsigned alternative. Never add packages in this step.
    headers="linux-headers-$release"
    status="$(dpkg-query -W -f='${db:Status-Status}' "$headers" 2>/dev/null || true)"
    if [[ "$status" == installed ]]; then obsolete+=("$headers"); fi
    obsolete+=("$expected")
  done
  if (( ${#obsolete[@]} > 0 )); then
    echo "Removing superseded kernel packages from the ISO build root: ${obsolete[*]}" >&2
    # dpkg operates only on these exact names. A dependency conflict
    # aborts the build instead of resolving via a different kernel.
    DEBIAN_FRONTEND=noninteractive dpkg --purge "${obsolete[@]}" >&2 || return 1
  fi
  local -a remaining=()
  for image in "$boot_dir"/vmlinuz-*; do [[ ! -f "$image" ]] || remaining+=("$image"); done
  if [[ "${#remaining[@]}" != 1 || "${remaining[0]:-}" != "$boot_dir/vmlinuz-$selected" ]]; then
    echo "ERROR: Expected a single live boot kernel after package cleanup." >&2
    return 1
  fi
  printf '%s
' "$selected"
}
# END LIGHTNAS BUILD-ONLY KERNEL SELECTION

echo "=== Synchronizing Debian kernel and ZFS DKMS inside live root ==="
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y linux-image-amd64 linux-headers-amd64 zfs-dkms
# A mirror rollover during this same build can install a second kernel.
# live-build's GRUB step expects one /boot/vmlinuz-* in this build chroot.
kernel_version="$(normalize_live_boot_kernel /boot /lib/modules)"
for module in ext4 fat vfat; do
  modinfo -k "$kernel_version" "$module" >/dev/null 2>&1 || {
    echo "ERROR: $module module not installed for live kernel $kernel_version" >&2
    exit 1
  }
done
dkms autoinstall -k "$kernel_version"
depmod -a "$kernel_version"
modinfo -k "$kernel_version" zfs >/dev/null || {
  echo "ERROR: ZFS module failed to build for live kernel $kernel_version" >&2
  exit 1
}
echo "Matched kernel storage modules: $kernel_version"
# The packaged initramfs and kernel must both come from this same release.
update-initramfs -u -k "$kernel_version"
[[ -s "/boot/initrd.img-$kernel_version" ]] || {
  echo "ERROR: initramfs missing for live kernel $kernel_version" >&2
  exit 1
}

#
# NetworkManager is the LightNAS host networking engine.
#
systemctl enable NetworkManager.service >/dev/null 2>&1 || true

#
# Native system containers.
#
# Do not start the private 10.77 bridge preemptively. Runtime provisioning
# enables it only for an explicit compatibility/NAT mode after host LAN setup.
systemctl disable lxc-net.service >/dev/null 2>&1 || true

#
# Native VM runtime.
#
if systemctl list-unit-files libvirtd.socket >/dev/null 2>&1; then
  systemctl enable libvirtd.socket >/dev/null 2>&1 || true
fi

echo
echo "=== LightNAS chroot configuration complete ==="
EOF

chmod 755 config/hooks/live/0100-lightnas.hook.chroot

#
# Build ISO.
#
echo
echo "=================================================="
echo "Building LightNAS ISO"
echo "=================================================="

lb build

#
# Validate that the finished image contains the installer payload before it is
# published. The graphical installer is preferred, while the text installer
# remains an explicit fallback for older or unusual graphics hardware.
# Verify LightNAS-native installer and boot scripts are staged.
test -s config/includes.chroot/opt/lightnas/scripts/lightnas-native-install.sh || {
  echo "ERROR: native LightNAS installer missing." >&2; exit 1;
}
#
echo
echo "=== Verifying final LightNAS filesystem ==="

SQUASHFS="binary/live/filesystem.squashfs"

if [[ ! -f "${SQUASHFS}" ]]; then
  echo "ERROR: ${SQUASHFS} was not created." >&2
  exit 1
fi

if ! unsquashfs -l "${SQUASHFS}" |
  grep -Eq '/lib/modules/.*/(updates/dkms/)?zfs\.ko(\.(xz|zst|gz))?$'; then

  echo >&2
  echo "==================================================" >&2
  echo "LIGHTNAS ISO BUILD FAILED" >&2
  echo "Final filesystem does NOT contain zfs.ko" >&2
  echo "ISO will not be published." >&2
  echo "==================================================" >&2

  exit 1
fi

echo "ZFS module confirmed inside final LightNAS filesystem."

# The live kernel must be able to mount the ext4 root and FAT EFI volumes.
# Earlier QEMU install qualification exposed that these modules were absent
# at runtime despite ZFS passing the build-only verification.
echo "=== Checking live ISO storage kernel modules ==="
MODULE_LIST="$(mktemp)"
trap 'rm -f "$MODULE_LIST"' EXIT
unsquashfs -l "$SQUASHFS" >"$MODULE_LIST"
for fs in ext4 vfat fat; do
  if ! grep -Eq "/(lib|usr/lib)/modules/[^/]+/kernel/fs/.*/${fs}\\.ko(\\.(xz|zst|gz))?$" "$MODULE_LIST"; then
    echo "ERROR: Live root filesystem is missing ${fs}.ko for ext4/FAT storage." >&2
    echo "Refusing to publish an ISO that cannot mount its installation disk." >&2
    exit 1
  fi
done
echo "ext4, fat and vfat kernel modules are present in the live root filesystem."

# A Debian live-build binary-stage kernel can differ from the one whose
# modules were installed in the squashfs. This happened in CI: vmlinuz
# 6.12.117 was paired with /lib/modules/6.12.107, breaking ext4 mounts.
# Use the exact kernel/initrd pair from the packaged root, never a mismatched
# independent live-build kernel. Do not upload an image if extraction fails.
mapfile -t packaged_kernels < <(
  sed -nE 's@.*/(lib|usr/lib)/modules/([^/]+)/updates/dkms/zfs\.ko(\.(xz|zst|gz))?$@\2@p' "$MODULE_LIST" | sort -Vu -r
)
matched_kernel=""
for candidate in "${packaged_kernels[@]}"; do
  compatible=1
  for fs in ext4 vfat fat; do
    # Match kernel release literally: Debian names contain '+' which is a
    # regex quantifier, so grep -E silently misses real modules.
    if ! awk -v path="/${candidate}/kernel/fs/" -v mod="${fs}" '
      index($0, path) && $0 ~ ("/" mod "\\.ko(\\.(xz|zst|gz))?$") { found = 1 }
      END { exit !found }
    ' "$MODULE_LIST"; then
      compatible=0
      break
    fi
  done
  [[ "$compatible" -eq 1 ]] || continue
  matched_kernel="$candidate"
  break
done
[[ -n "$matched_kernel" ]] || {
  echo "ERROR: No packaged kernel has matching ext4, fat, vfat AND ZFS modules." >&2
  printf 'ZFS kernel versions: %s\n' "${packaged_kernels[*]}" >&2
  grep -E '/(lib|usr/lib)/modules/.*/kernel/fs/.*/(ext4|fat|vfat)\.ko' "$MODULE_LIST" | head -30 >&2 || true
  exit 1
}
echo "Using packaged LightNAS kernel: $matched_kernel"
SYNC_TEMP="$(mktemp -d)"
trap 'rm -f "$MODULE_LIST"; rm -rf "$SYNC_TEMP"' EXIT
for part in vmlinuz initrd.img; do
  source_file="boot/${part}-${matched_kernel}"
  output_file="$SYNC_TEMP/$part"
  if [[ -s "chroot/$source_file" ]]; then
    cp "chroot/$source_file" "$output_file"
  elif ! unsquashfs -cat "$SQUASHFS" "$source_file" >"$output_file"; then
    echo "ERROR: cannot extract $source_file for packaged module kernel" >&2
    exit 1
  fi
  [[ -s "$output_file" ]] || {
    echo "ERROR: no matching $part for kernel $matched_kernel" >&2
    exit 1
  }
done
kernel_files=(binary/live/vmlinuz*)
initrd_files=(binary/live/initrd*)
[[ -f "${kernel_files[0]}" && -f "${initrd_files[0]}" ]] || {
  echo 'ERROR: live-build did not generate kernel/initrd output paths' >&2
  exit 1
}
for dest in "${kernel_files[@]}"; do install -m 0644 "$SYNC_TEMP/vmlinuz" "$dest"; done
for dest in "${initrd_files[@]}"; do install -m 0644 "$SYNC_TEMP/initrd.img" "$dest"; done
echo "Aligned every ISO boot kernel/initrd path to kernel $matched_kernel"



#
# Final bootloader branding repair: live-build may regenerate GRUB *after*
# binary hooks. Remaster changed menu files into the ISO and replay El Torito
# metadata, rather than merely editing the staging tree.
#
echo "=== Configuring LightNAS-native live ISO boot ==="
# Branding must cover every GRUB config (including loopback and generated submenu
# configs), not only the two files used to prepend the native boot entry.
# Keep recovery entries, but do not expose Debian branding in any boot menu.
while IFS= read -r -d '' cfg; do
  sed -i -E \
    -e 's/Debian GNU\/Linux( 13( \(trixie\))?)?/LightNAS/g' \
    -e 's/Live system \(amd64\)/LightNAS Recovery (amd64)/g' \
    "$cfg"
done < <(find binary/boot/grub -type f \( -name '*.cfg' -o -name '*.conf' \) -print0 2>/dev/null)


# Native live system boots the LightNAS installer; no Debian Installer payload.
for cfg in binary/boot/grub/grub.cfg binary/boot/grub/loopback.cfg; do
  [[ -f "$cfg" ]] || continue
  sed -i -e 's/Debian GNU\/Linux 13 (trixie)/LightNAS/g' -e 's/Debian GNU\/Linux/LightNAS/g' "$cfg"
  grep -q 'lightnas-native-live' "$cfg" || {
    tmp="$(mktemp)"
    cat >"$tmp" <<'NATIVE_GRUB'
set default=0
set timeout_style=menu
set timeout=8
menuentry "Install LightNAS" --id=lightnas-native-live {
  linux /live/vmlinuz boot=live components systemd.unit=multi-user.target quiet lightnas.installer=1
  initrd /live/initrd.img
}
menuentry "Install LightNAS (Keyboard Mode)" --id=lightnas-native-keyboard {
  linux /live/vmlinuz boot=live components nomodeset systemd.unit=multi-user.target lightnas.installer=1 lightnas.installer_ui=keyboard
  initrd /live/initrd.img
}
NATIVE_GRUB
    # live-build sometimes names kernels with suffixes; replace in a later pass.
    kernel="$(find binary/live -maxdepth 1 -name 'vmlinuz*' -printf '%f\n' | head -1)"
    initrd="$(find binary/live -maxdepth 1 -name 'initrd*' -printf '%f\n' | head -1)"
    [[ -n "$kernel" && -n "$initrd" ]] || exit 1
    sed -i "s|/live/vmlinuz |/live/$kernel |; s|/live/initrd.img|/live/$initrd|" "$tmp"
    sed -E '/^set default=/d; /^set timeout=/d; /^set timeout_style=/d' "$cfg" >>"$tmp"
    mv "$tmp" "$cfg"
  }
done
for cfg in binary/isolinux/isolinux.cfg binary/syslinux/syslinux.cfg; do
  [[ -f "$cfg" ]] || continue
  kernel="$(find binary/live -maxdepth 1 -name 'vmlinuz*' -printf '%f\n' | head -1)"
  initrd="$(find binary/live -maxdepth 1 -name 'initrd*' -printf '%f\n' | head -1)"
  [[ -n "$kernel" && -n "$initrd" ]] || exit 1
  tmp="$(mktemp)"
  cat >"$tmp" <<NATIVE_BIOS
DEFAULT lightnas-native-live
PROMPT 0
TIMEOUT 80
LABEL lightnas-native-live
  MENU LABEL ^Install LightNAS
  KERNEL /live/$kernel
  APPEND initrd=/live/$initrd boot=live components systemd.unit=multi-user.target quiet lightnas.installer=1
LABEL lightnas-native-keyboard
  MENU LABEL Install LightNAS (Keyboard Mode)
  KERNEL /live/$kernel
  APPEND initrd=/live/$initrd boot=live components nomodeset systemd.unit=multi-user.target lightnas.installer=1 lightnas.installer_ui=keyboard
NATIVE_BIOS
  sed -E '/^[[:space:]]*(default|menu default|timeout|prompt)[[:space:]]/Id' "$cfg" >>"$tmp"
  mv "$tmp" "$cfg"
done
if [[ -d binary/isolinux ]]; then
  install -m 0644 "${BUILD_DIR}/lightnas-splash.png" binary/isolinux/splash.png
fi

#
# Find resulting ISO.
#
ISO="$(find . -maxdepth 1 -name '*.iso' -type f -print -quit)"

[[ -n "${ISO}" ]] || {
  echo 'Build did not produce an ISO.' >&2
  exit 1
}
if [[ -d binary/boot/grub || -d binary/isolinux || -d binary/syslinux ]]; then
  BRANDED_ISO="${ISO%.iso}-branded.iso"
  # Update ONLY modified menu configurations. Never replace entire /isolinux:
  # xorriso -update_r deletes boot.cat and can invalidate El Torito replay.
  update_args=()
  for subdir in boot/grub isolinux syslinux; do
    [[ -d "binary/$subdir" ]] || continue
    while IFS= read -r -d '' cfg; do
      relative="${cfg#binary/}"
      update_args+=(-update "$cfg" "/$relative")
    done < <(find "binary/$subdir" -type f \
      \( -name '*.cfg' -o -name '*.conf' -o -name 'splash.png' \) -print0)
  done
  # Kernel and initrd files were aligned after live-build; update the
  # actual ISO contents, not only the working tree and boot menu paths.
  while IFS= read -r -d '' live_file; do
    update_args+=(-update "$live_file" "/${live_file#binary/}")
  done < <(find binary/live -maxdepth 1 -type f \( -name 'vmlinuz*' -o -name 'initrd*' \) -print0)
  (( ${#update_args[@]} > 0 )) || {
    echo 'ERROR: no boot menu configuration files found to remaster.' >&2
    exit 1
  }
  xorriso -indev "$ISO" -outdev "$BRANDED_ISO" \
    "${update_args[@]}" -boot_image any replay -commit
  test -s "$BRANDED_ISO"
  mv -f "$BRANDED_ISO" "$ISO"
fi

echo
echo "=== Verifying BIOS + UEFI bootability ==="
ELTORITO_REPORT="$(xorriso -indev "${ISO}" -report_el_torito plain 2>/dev/null || true)"
if ! grep -qi 'BIOS' <<<"${ELTORITO_REPORT}"; then
  echo 'ERROR: generated ISO does not advertise a BIOS El Torito boot image.' >&2
  exit 1
fi
if ! grep -Eqi 'UEFI|EFI' <<<"${ELTORITO_REPORT}"; then
  echo 'ERROR: generated ISO does not advertise a UEFI boot image.' >&2
  exit 1
fi
echo 'BIOS and UEFI boot entries confirmed.'

echo
echo "=== Verifying native live boot files ==="
ISO_FILE_LIST="$(xorriso -indev "${ISO}" -find / -type f -exec lsdl -- 2>/dev/null || true)"
grep -q '/live/' <<<"$ISO_FILE_LIST" || { echo "ERROR: live boot missing." >&2; exit 1; }
#
# Copy final artifact.
#
cp "${ISO}" "${OUTPUT}"

#
# SHA256 checksum.
#
sha256sum "${OUTPUT}" >"${OUTPUT}.sha256"

echo
echo "=================================================="
echo "LightNAS ISO build SUCCESSFUL"
echo "=================================================="
echo
echo "ISO:"
echo "${OUTPUT}"
echo
echo "SHA256:"
cat "${OUTPUT}.sha256"

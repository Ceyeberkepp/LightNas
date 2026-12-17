#!/usr/bin/env bash
# LightNAS native offline installation. Intentionally never chooses a disk.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die() { echo "LightNAS installer: $*" >&2; exit 1; }
stage() {
  if [[ "${LIGHTNAS_INSTALL_GUI_PROGRESS:-}" == 1 ]]; then
    printf 'LIGHTNAS_STAGE:%s:%s\n' "$1" "$2"
  elif [[ "${3:-}" == terminal ]]; then
    printf 'LIGHTNAS_STAGE:%s\n' "$2"
  fi
}
[[ $EUID == 0 ]] || die "Root privileges required"
# A graphical Xorg crash must never allow a second installer to erase the disk
# while the first installation continues in the background.
exec 9>/run/lightnas-install.lock
flock -n 9 || die "Another LightNAS installation is still running; refusing concurrent disk operations"
[[ -e /run/live/medium || -e /lib/live/mount/medium ]] || die "Boot from the LightNAS live ISO first"
[[ $# == 1 && "$1" == /dev/* ]] || die "Provide exactly one disk path"
disk="$(readlink -f "$1")"
[[ -b "$disk" && "$(lsblk -dn -o TYPE "$disk" | xargs)" == disk ]] || die "Select a whole physical or virtual disk"
[[ "$(lsblk -dn -o RO "$disk" | xargs)" == 0 ]] || die "Read-only disk"
(( $(blockdev --getsize64 "$disk") >= 37580963840 )) || die "At least 35 GiB is required"
[[ "${LIGHTNAS_ERASE_CONFIRM:-}" == "CONFIRM_ERASE:$disk" || "${LIGHTNAS_ERASE_CONFIRM:-}" == "ERASE:$disk" ]] || die "Explicit erase confirmation missing"
# Confirm the explicit fresh administrator before any disk changes.
admin_name="${LIGHTNAS_INSTALL_ADMIN:-}"
hostname_value="${LIGHTNAS_INSTALL_HOSTNAME:-lightnas}"
if [[ -n "$admin_name" ]]; then
  credential="${LIGHTNAS_INSTALL_PASSWORD_FILE:-}"
  [[ -n "$credential" && -f "$credential" && ! -L "$credential" ]] || die "Administrator password file missing"
  [[ "$(stat -c '%a' "$credential")" == 600 && "$(stat -c '%u' "$credential")" == 0 ]] || die "Password file must be root-owned mode 0600"
  getent passwd "$admin_name" >/dev/null && die "Administrator name already belongs to a system account"
  web_name="${hostname_value:0:32}"
  [[ ${#web_name} -ge 2 ]] || web_name="LightNAS"
  NODE_OPTIONS= node /opt/lightnas/scripts/lightnas-seed-installer-admin.mjs --check "$admin_name" "$web_name" "${LIGHTNAS_INSTALL_TIMEZONE:-UTC}" "$hostname_value" "${LIGHTNAS_INSTALL_FQDN:-}" < "$credential" || die "Choose a new administrator (3–31 characters) and valid password"
fi
# Validate network configuration before any destructive operation.
network_config="${LIGHTNAS_INSTALL_NETWORK_CONFIG:-}"
if [[ -n "$network_config" ]]; then
  [[ -f "$network_config" && ! -L "$network_config" ]] || die "Network configuration file missing"
  python3 /opt/lightnas/scripts/lightnas-install-network.py --config "$network_config" --check || die "Invalid network configuration"
fi
source="$(findmnt -no SOURCE /run/live/medium 2>/dev/null || findmnt -no SOURCE /lib/live/mount/medium 2>/dev/null || true)"
if [[ "$source" == /dev/* ]]; then
  media_parent="$(lsblk -no PKNAME "$source" 2>/dev/null | head -1)"
  [[ "$source" != "$disk" && "/dev/$media_parent" != "$disk" ]] || die "Refusing to erase the boot media"
fi
[[ -z "$(lsblk -nr -o MOUNTPOINTS "$disk" | tr -d '[:space:]')" ]] || die "Selected disk has mounted filesystems"
for cmd in sgdisk wipefs mkfs.vfat mkfs.ext4 rsync grub-install update-grub; do command -v "$cmd" >/dev/null || die "Missing dependency $cmd"; done
# Do not erase an installation target if the running live kernel cannot
# mount the filesystems we are about to create. Direct init=/bin/bash QEMU
# qualification skips normal udev/systemd module loading, so load explicitly.
command -v modprobe >/dev/null || die "Missing kernel module loader (modprobe)"
modprobe ext4 || die "Live kernel cannot load ext4 support; disk untouched"
modprobe vfat || die "Live kernel cannot load EFI FAT support; disk untouched"
grep -qw ext4 /proc/filesystems || die "ext4 support unavailable; disk untouched"
grep -qw vfat /proc/filesystems || die "vfat support unavailable; disk untouched"
target=/mnt/lightnas-install-target
[[ ! -e "$target/etc/fstab" ]] || die "Installation target mountpoint is in use"
mkdir -p "$target"
cleanup() { umount -R "$target" 2>/dev/null || true; }
trap cleanup EXIT
echo "Installing LightNAS to $disk. This disk will be erased."
stage 1 "Preparing the selected disk..."
wipefs -a "$disk"
sgdisk --zap-all "$disk"
sgdisk -n 1:1MiB:+4MiB -t 1:ef02 -c 1:"LightNAS BIOS" "$disk"
sgdisk -n 2:0:+512MiB -t 2:ef00 -c 2:"LightNAS EFI" "$disk"
sgdisk -n 3:0:0 -t 3:8300 -c 3:"LightNAS System" "$disk"
partprobe "$disk" || true
udevadm settle --timeout=30 || true
part() { if [[ "$disk" =~ [0-9]$ ]]; then echo "${disk}p$1"; else echo "${disk}$1"; fi; }
esp="$(part 2)"; root="$(part 3)"
for i in {1..30}; do [[ -b "$esp" && -b "$root" ]] && break; sleep 1; done
[[ -b "$esp" && -b "$root" ]] || die "Kernel did not detect partitions"
stage 2 "Formatting the EFI and system partitions..." terminal
mkfs.vfat -F32 -n LNAS_EFI "$esp"
mkfs.ext4 -F -L LIGHTNAS_ROOT "$root"
stage 2 "Mounting the newly formatted partitions..." terminal
mount -t ext4 "$root" "$target" || die "Cannot mount new LightNAS root filesystem ($root)"
mkdir -p "$target/boot/efi"
mount -t vfat "$esp" "$target/boot/efi" || die "Cannot mount EFI system partition ($esp)"
stage 3 "Copying LightNAS system files (this can take several minutes)..." terminal
rsync -aHAX --numeric-ids --one-file-system --out-format="Copying %n" \
  --exclude='/dev/*' --exclude='/proc/*' --exclude='/sys/*' \
  --exclude='/run/*' --exclude='/tmp/*' --exclude='/mnt/*' \
  --exclude='/media/*' --exclude='/lost+found' \
  --exclude='/var/lib/lightnas/state.json*' --exclude='/var/lib/lightnas/license-receipt.json*' \
  / "$target/" || die "Copying the LightNAS system to $root failed"
stage 4 "Filesystem copy completed. Configuring the installed system..." terminal
mkdir -p "$target"/{dev,proc,sys,run,tmp,mnt,media}
chmod 1777 "$target/tmp"
# Mount the essential kernel filesystems BEFORE any chroot operation. Linux
# account tools, systemctl and GRUB otherwise run in an incomplete environment
# (the live root copy deliberately excludes /dev, /proc, /sys and /run).
for p in dev proc sys run; do
  mount --rbind "/$p" "$target/$p"
  mount --make-rslave "$target/$p"
done
# Stage the chosen DHCP/static profile into the installed root only.
# Never change the live installer network during disk installation.
if [[ -n "$network_config" ]]; then
  python3 /opt/lightnas/scripts/lightnas-install-network.py --config "$network_config" --target "$target" || die "Cannot stage network profile"
fi
printf 'UUID=%s / ext4 defaults,noatime 0 1\nUUID=%s /boot/efi vfat umask=0077 0 2\n' \
  "$(blkid -s UUID -o value "$root")" "$(blkid -s UUID -o value "$esp")" > "$target/etc/fstab"
# Apply only values explicitly supplied by the guided installer.
hostname_value="${LIGHTNAS_INSTALL_HOSTNAME:-lightnas}"
[[ "$hostname_value" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$ ]] || die "Invalid hostname"
printf '%s\n' "$hostname_value" >"$target/etc/hostname"
if [[ -n "${LIGHTNAS_INSTALL_FQDN:-}" ]]; then
  [[ "${LIGHTNAS_INSTALL_FQDN}" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$ ]] || die "Invalid FQDN"
  printf '127.0.1.1 %s %s\n' "$LIGHTNAS_INSTALL_FQDN" "$hostname_value" >>"$target/etc/hosts"
fi
if [[ -n "${LIGHTNAS_INSTALL_TIMEZONE:-}" ]]; then
  tz="$LIGHTNAS_INSTALL_TIMEZONE"
  [[ "$tz" != *..* && "$tz" != /* && -f "$target/usr/share/zoneinfo/$tz" ]] || die "Invalid time zone"
  ln -sfn "/usr/share/zoneinfo/$tz" "$target/etc/localtime"
  printf '%s\n' "$tz" >"$target/etc/timezone"
fi
if [[ -n "$admin_name" ]]; then
  [[ ! -e "$target/var/lib/lightnas/state.json" && ! -L "$target/var/lib/lightnas/state.json" ]] || die "Existing appliance setup cannot be replaced"
  if chroot "$target" id "$admin_name" >/dev/null 2>&1; then die "Administrator name already exists in target"; fi
  chroot "$target" useradd -m -s /bin/bash -G sudo "$admin_name"
  # Both consumers receive the same validated protected file via stdin.
  { printf '%s:' "$admin_name"; cat "$credential"; printf '\n'; } | chroot "$target" chpasswd
  effective_zone="${LIGHTNAS_INSTALL_TIMEZONE:-}"
  if [[ -z "$effective_zone" && -f "$target/etc/timezone" ]]; then
    IFS= read -r effective_zone < "$target/etc/timezone" || true
  fi
  NODE_OPTIONS= chroot "$target" runuser -u lightnas -- /usr/bin/env node /opt/lightnas/scripts/lightnas-seed-installer-admin.mjs --seed "$admin_name" "$web_name" "${effective_zone:-UTC}" "$hostname_value" "${LIGHTNAS_INSTALL_FQDN:-}" < "$credential" || die "Cannot initialize fresh web administrator"
fi
chroot "$target" passwd -l root >/dev/null
# The installed appliance is headless. The installer UI belongs only to
# the live ISO, not the installed boot target.
chroot "$target" systemctl disable lightnas-display-console.service 2>/dev/null || true
chroot "$target" systemctl set-default multi-user.target
rm -f "$target/etc/systemd/system/graphical.target.wants/lightnas-display-console.service"
cat >"$target/etc/systemd/system/lightnas-console-banner.service" <<'BANNER_UNIT'
[Unit]
Description=LightNAS appliance login banner
After=NetworkManager.service network-online.target
Wants=network-online.target
ConditionPathExists=/etc/lightnas-installed

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/lightnas-console-banner

[Install]
WantedBy=multi-user.target
BANNER_UNIT
install -d "$target/usr/local/sbin"
cat >"$target/usr/local/sbin/lightnas-console-banner" <<'BANNER_SCRIPT'
#!/bin/bash
set -eu
host="$(hostname -s)"
ip="$(ip -4 -o addr show scope global 2>/dev/null | awk '$2 !~ /^(docker|virbr|veth|br-|lxc)/ {split($4, a, "/"); print a[1]; exit}')"
ip="${ip:-<appliance-ip>}"
{
  printf '\n'
  printf 'LightNAS Appliance\n'
  printf 'Web Console: https://%s:3080\n' "$ip"
  printf 'Hostname:    %s\n' "$host"
  printf '\nTo manage your LightNAS system, use the web console.\n\n'
} >/etc/issue
cp /etc/issue /etc/issue.net
BANNER_SCRIPT
chmod 0755 "$target/usr/local/sbin/lightnas-console-banner"
mkdir -p "$target/etc/systemd/system/multi-user.target.wants"
ln -sfn ../lightnas-console-banner.service "$target/etc/systemd/system/multi-user.target.wants/lightnas-console-banner.service"
# Update /etc/issue before the initial login prompt, not only after network-online.
chroot "$target" /usr/local/sbin/lightnas-console-banner || true

touch "$target/etc/lightnas-installed"
rm -f "$target/etc/systemd/system/multi-user.target.wants/lightnas-native-installer.service"
# Generate a unique appliance certificate, never ship TLS private keys in the ISO.
command -v openssl >/dev/null || die "OpenSSL required for HTTPS setup"
tls_dir="$target/etc/lightnas/tls"
install -d -m 0750 "$tls_dir"
host_san="$(cat "$target/etc/hostname")"
san="DNS:localhost,DNS:$host_san,IP:127.0.0.1"
if [[ -n "${LIGHTNAS_INSTALL_FQDN:-}" ]]; then san+=",DNS:$LIGHTNAS_INSTALL_FQDN"; fi
while read -r ip; do
  [[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] && san+=",IP:$ip"
done < <(hostname -I | tr " " "\n" | sort -u)
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 397 \
  -keyout "$tls_dir/nas.key" -out "$tls_dir/nas.crt" \
  -subj "/CN=$host_san" -addext "subjectAltName=$san" \
  -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
lightnas_gid="$(awk -F: '$1=="lightnas"{print $3}' "$target/etc/group")"
[[ -n "$lightnas_gid" ]] || die "LightNAS service group missing"
chown "0:$lightnas_gid" "$tls_dir" "$tls_dir/nas.key" "$tls_dir/nas.crt"
chmod 0750 "$tls_dir"; chmod 0640 "$tls_dir/nas.key"; chmod 0644 "$tls_dir/nas.crt"
install -d "$target/etc/systemd/system/lightnas.service.d"
cat >"$target/etc/systemd/system/lightnas.service.d/20-iso-https.conf" <<'TLS_UNIT'
[Service]
Environment=LIGHTNAS_TLS_CERT_FILE=/etc/lightnas/tls/nas.crt
Environment=LIGHTNAS_TLS_KEY_FILE=/etc/lightnas/tls/nas.key
TLS_UNIT
stage 5 "Installing the bootloader and finalizing..."
chroot "$target" grub-install --target=i386-pc --recheck "$disk"
chroot "$target" grub-install --target=x86_64-efi --efi-directory=/boot/efi --bootloader-id=LightNAS --removable --no-nvram
chroot "$target" update-grub
# Preserve an optional plan for review after first boot. This file never
# authorizes disk writes; only the selected boot disk is modified here.
storage_plan="${LIGHTNAS_INSTALL_STORAGE_PLAN:-}"
if [[ "$storage_plan" == /run/lightnas-storage-plan-* && -f "$storage_plan" && ! -L "$storage_plan" &&
      "$(stat -c '%u:%a' "$storage_plan")" == "0:600" && "$(stat -c '%s' "$storage_plan")" -le 65536 ]]; then
  if install -D -m 0640 -o 0 -g "$lightnas_gid" "$storage_plan" "$target/etc/lightnas/data-pool-plan.json"; then
    echo "Data RAID plan saved. Review it using Storage after first boot; no data drives were formatted."
  else
    echo "LightNAS: could not save the optional data RAID plan. Configure storage after first boot." >&2
  fi
fi
sync
echo "LightNAS installation complete. Remove ISO and reboot."

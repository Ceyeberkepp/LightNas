#!/usr/bin/env bash
# LightNAS native interactive installer console, never auto-erases disks.
# Called after X exits. A zero exit status alone does not establish that
# the operator cancelled or finished; xinit can return zero on client exit.
classify_graphical_exit() {
  case "${1:-}" in
    cancelled|completed) printf '%s\n' done ;;
    rescue) printf '%s\n' keyboard ;;
    started|failed) printf '%s\n' inspect ;;
    *) printf '%s\n' keyboard ;;
  esac
}
if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return 0; fi
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ -e /etc/lightnas-installed ]] && exit 0
[[ -e /run/live/medium || -e /lib/live/mount/medium ]] || exit 0
 # Keep routine kernel notices from drawing across the ncurses installer.
# Errors are still available via dmesg and journalctl.
if [[ -w /proc/sys/kernel/printk ]]; then
  printf '3 4 1 3\n' >/proc/sys/kernel/printk || true
fi
clear || true
printf '\n       LightNAS Native Installer\n'
printf '       Detecting storage, networking and graphics...\n\n'
if command -v /opt/lightnas/scripts/lightnas-hardware-report.sh >/dev/null; then
  /bin/bash /opt/lightnas/scripts/lightnas-hardware-report.sh > /run/lightnas-hardware-report.log 2>&1 || true
fi
if [[ -n "${DISPLAY:-}" ]]; then
  :
elif [[ -x /usr/bin/xinit && -f /opt/lightnas/scripts/lightnas-guided-installer.py ]]; then
  # Attempt software-friendly X first. If no graphics, fall back automatically
  # to a keyboard-operated terminal wizard without stopping installation.
  # A working graphical installer must remain open until the user finishes.
  # The former 35-second timeout killed it during normal use.
  # systemd owns tty1: start X on the same controlling VT so logind input\n  # access (VirtualBox USB tablet/mouse and physical keyboards) is valid.\n  # Ensure the live system initializes input/graphics BEFORE starting X.
  # USB tablet, PS/2 and common virtual DRM adapters use kernel HID/DRM.
  modprobe usbhid 2>/dev/null || true
  modprobe hid_generic 2>/dev/null || true
  modprobe psmouse 2>/dev/null || true
  modprobe atkbd 2>/dev/null || true
  modprobe i8042 2>/dev/null || true
  modprobe hid_multitouch 2>/dev/null || true
  udevadm trigger --subsystem-match=input --action=add >/dev/null 2>&1 || true
  udevadm settle --timeout=10 >/dev/null 2>&1 || true
  # Prevent old generated Xorg configurations from forcing a nonexistent
  # /dev/fb0; let Xorg autoselect DRM/modesetting and libinput.
  install -d /etc/X11/xorg.conf.d
  rm -f /etc/X11/xorg.conf.d/90-lightnas-virtualbox.conf
  export LIBGL_ALWAYS_SOFTWARE=1
  export GALLIUM_DRIVER=llvmpipe
  # Verify that udev exposed input devices before launching the graphical wizard.
  # VirtualBox may report a mouse-integration failure when its pointing-device
  # setting is incompatible with the guest. Alt+N/Alt+B and Tab remain usable.
  ls -l /dev/input/event* > /run/lightnas-input-devices.log 2>&1 || true
  # The session marker is private, stores no user inputs, and lives only
  # in the live OS. Never infer whether disk work began from X's exit code.
  if state_dir=$(mktemp -d /run/lightnas-gui-session.XXXXXXXX); then
    export LIGHTNAS_GUI_SESSION_STATE="$state_dir/outcome"
    code=0
    xinit /usr/bin/python3 /opt/lightnas/scripts/lightnas-guided-installer.py -- :0 vt1 -keeptty -nolisten tcp -logfile /var/log/lightnas-installer-xorg.log >/run/lightnas-installer-x.log 2>&1 || code=$?
    state=
    if [[ -f "$LIGHTNAS_GUI_SESSION_STATE" ]]; then
      read -r state < "$LIGHTNAS_GUI_SESSION_STATE" || true
    fi
    case "$state" in cancelled|completed|rescue|started|failed) ;; *) state=unrecorded ;; esac
    printf 'Graphical session exited (xinit=%s, state=%s).\n' "$code" "$state" >>/run/lightnas-installer-x.log
    unset LIGHTNAS_GUI_SESSION_STATE
    case "$(classify_graphical_exit "$state")" in
      done) exit 0 ;;
      inspect)
        printf '\nLightNAS: disk installation had started. No automatic retry was made.\n'
        printf 'Review /var/log/lightnas-native-install.log and /run/lightnas-installer-x.log.\n'
        if command -v whiptail >/dev/null && [[ -s /var/log/lightnas-native-install.log ]]; then
          whiptail --title 'Installation interrupted; review log before retrying' --textbox /var/log/lightnas-native-install.log 23 85 || true
        fi
        exit 1
        ;;
      keyboard) ;;
    esac
  fi
  printf '\nLightNAS: graphical installer closed before disk work; using keyboard installer.\n'
  printf 'Graphics diagnostics: /run/lightnas-installer-x.log and /var/log/lightnas-installer-xorg.log.\n'
fi
if ! command -v whiptail >/dev/null; then
  echo "Graphical environment unavailable; whiptail is missing."
  exec /bin/bash
fi
while true; do
  selection="$(whiptail --title 'LightNAS Installer' --menu 'Select next step' 19 75 9 \
    network 'Configure Ethernet or Wi-Fi' \
    disks 'Select destination disk and install' \
    hardware 'View hardware-driver report' \
    shell 'Open diagnostic shell' \
    exit 'Exit installer' 3>&1 1>&2 2>&3)" || exit 0
  case "$selection" in
    network)
      if [[ -x /usr/bin/nmtui ]]; then nmtui; else whiptail --msgbox 'NetworkManager console is not available.' 9 65; fi
      ;;
    hardware)
      whiptail --textbox /run/lightnas-hardware-report.log 23 85 || true
      ;;
    shell) /bin/bash ;;
    exit) exit 0 ;;
    disks)
      choices=()
      while read -r path size model; do
        [[ -n "$path" ]] && choices+=("$path" "$size $model")
      done < <(lsblk -dnp -o PATH,SIZE,MODEL -P | sed -n 's/.*PATH="\([^"]*\)".*SIZE="\([^"]*\)".*MODEL="\([^"]*\)".*/\1 \2 \3/p')
      if (( ${#choices[@]} == 0 )); then
        whiptail --msgbox 'No installation disks detected.' 9 65
        continue
      fi
      disk="$(whiptail --title 'Select LightNAS installation disk' --menu 'ALL DATA on the selected disk will be erased.' 22 85 12 "${choices[@]}" 3>&1 1>&2 2>&3)" || continue
      if whiptail --title 'Confirm destructive installation' --yesno "PERMANENTLY ERASE ALL DATA on $disk and install LightNAS? This cannot be undone." 12 76; then
        export LIGHTNAS_ERASE_CONFIRM="CONFIRM_ERASE:$disk"
        if /bin/bash /opt/lightnas/scripts/lightnas-native-install.sh "$disk" >/run/lightnas-install.log 2>&1; then
          whiptail --msgbox 'LightNAS installed. Remove the ISO before rebooting.' 10 70
          exit 0
        else
          whiptail --textbox /run/lightnas-install.log 23 85 || true
        fi
      fi
      ;;
  esac
done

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

# Intentionally contains no Xorg lines, command line, host details, or
# form values. Kept across wizard restarts in this live boot, not on target disk.
graphical_exit_record() {
  local code="${1:-}" state="${2:-}" page="${3:-}"
  case "$code" in 0|[1-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5]) ;; *) code=unknown ;; esac
  case "$state" in cancelled|completed|rescue|started|failed) ;; *) state=unrecorded ;; esac
  case "$page" in Welcome|Storage|Locale|Administrator|Network|Summary|Install) ;; *) page=unknown ;; esac
  printf 'version=1 xinit=%s state=%s last_page=%s next=%s\n' \
    "$code" "$state" "$page" "$(classify_graphical_exit "$state")"
}

publish_graphical_exit() {
  local record="$1" report=/run/lightnas-installer-last-exit.txt tmp
  if tmp=$(mktemp "${report}.XXXXXXXX"); then
    if ! printf '%s\n' "$record" >"$tmp" || ! mv -fT -- "$tmp" "$report"; then
      rm -f -- "$tmp"
    fi
  fi
  if command -v logger >/dev/null 2>&1; then
    logger -t lightnas-installer -- "$record" || true
  fi
}

installer_ui_from_cmdline() {
  local arg ui=graphical
  local -a args
  read -r -a args <<< "$1"
  for arg in "${args[@]}"; do
    case "$arg" in
      lightnas.installer_ui=keyboard) ui=keyboard ;;
    esac
  done
  printf '%s\n' "$ui"
}

keyboard_identity_valid() {
  [[ $1 =~ ^[a-z_][a-z0-9_-]{0,30}$ &&
     $2 =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$ &&
     ${#3} -ge 6 && $3 == "$4" && $3 != *:* && $3 != *$'\n'* ]]
}

native_install_disk() {
  /bin/bash /opt/lightnas/scripts/lightnas-native-install.sh "$1"
}

run_keyboard_install() (
  # All prompts and the explicit erase review finish before starting the
  # native installer. The local password never goes in argv or the environment.
  set +x
  local disk=$1 logfile=${2:-/run/lightnas-install.log} admin hostname pw repeat credential=''
  export -n pw repeat
  trap 'if [[ -n "$credential" ]]; then rm -f -- "$credential"; fi' EXIT
  trap 'exit 2' INT TERM HUP
  admin=$(whiptail --title 'Administrator account' --inputbox 'Administrator username' 10 60 admin 3>&1 1>&2 2>&3) || return 2
  hostname=$(whiptail --title 'Appliance name' --inputbox 'Hostname' 10 60 lightnas 3>&1 1>&2 2>&3) || return 2
  pw=$(whiptail --title 'Administrator account' --passwordbox 'Password (at least 6 characters)' 10 60 3>&1 1>&2 2>&3) || return 2
  repeat=$(whiptail --title 'Administrator account' --passwordbox 'Confirm password' 10 60 3>&1 1>&2 2>&3) || return 2
  if ! keyboard_identity_valid "$admin" "$hostname" "$pw" "$repeat"; then
    whiptail --msgbox 'Check the username and hostname. Passwords must match, have at least 6 characters, and contain no colon or newline.' 12 72
    return 2
  fi
  unset repeat
  whiptail --title 'Confirm destructive installation' --defaultno --yesno \
    "PERMANENTLY ERASE ALL DATA on $disk and install LightNAS as $hostname?" 12 76 || return 2
  umask 077
  credential=$(mktemp /run/lightnas-admin-keyboard.XXXXXXXX) || return 1
  printf '%s' "$pw" >"$credential" || return 1
  unset pw
  LIGHTNAS_ERASE_CONFIRM="CONFIRM_ERASE:$disk" \
    LIGHTNAS_INSTALL_ADMIN="$admin" \
    LIGHTNAS_INSTALL_HOSTNAME="$hostname" \
    LIGHTNAS_INSTALL_PASSWORD_FILE="$credential" \
    native_install_disk "$disk" >"$logfile" 2>&1
)

if [[ ${BASH_SOURCE[0]} != "$0" ]]; then return 0; fi
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ -e /etc/lightnas-installed ]] && exit 0
[[ -e /run/live/medium || -e /lib/live/mount/medium ]] || exit 0
if [[ "${1:-}" == --graphical-client ]]; then
  # Do not let X's saver or DPMS blank a physical display mid-setup.
  if command -v xset >/dev/null && command -v timeout >/dev/null; then
    timeout 2s xset s off >/dev/null 2>&1 || true
    timeout 2s xset s noblank >/dev/null 2>&1 || true
    timeout 2s xset -dpms >/dev/null 2>&1 || true
  fi
  exec /usr/bin/python3 /opt/lightnas/scripts/lightnas-guided-installer.py
fi
installer_ui=$(installer_ui_from_cmdline "$(< /proc/cmdline)")

 # Keep routine kernel notices from drawing across the ncurses installer.
# Errors are still available via dmesg and journalctl.
if [[ -w /proc/sys/kernel/printk ]]; then
  printf '3 4 1 3\n' >/proc/sys/kernel/printk || true
fi
clear || true
printf '\n       LightNAS Native Installer\n'
printf '       Detecting storage, networking and graphics...\n\n'
if command -v /opt/lightnas/scripts/lightnas-hardware-report.sh >/dev/null; then
  timeout 20s /bin/bash /opt/lightnas/scripts/lightnas-hardware-report.sh > /run/lightnas-hardware-report.log 2>&1 || true
fi
if [[ "$installer_ui" == keyboard ]]; then
  printf '\nLightNAS: keyboard installer selected. Graphics are not started.\n'
elif [[ -n "${DISPLAY:-}" ]]; then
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
    xinit /bin/bash /opt/lightnas/scripts/lightnas-native-wizard.sh --graphical-client -- :0 vt1 -keeptty -nolisten tcp -logfile /var/log/lightnas-installer-xorg.log >/run/lightnas-installer-x.log 2>&1 || code=$?
    state=
    if [[ -f "$LIGHTNAS_GUI_SESSION_STATE" ]]; then
      read -r state < "$LIGHTNAS_GUI_SESSION_STATE" || true
    fi
    case "$state" in cancelled|completed|rescue|started|failed) ;; *) state=unrecorded ;; esac
    last_page=unknown
    if [[ -f "$state_dir/page" ]]; then read -r last_page <"$state_dir/page" || true; fi
    case "$last_page" in Welcome|Storage|Locale|Administrator|Network|Summary|Install) ;; *) last_page=unknown ;; esac
    printf 'Graphical session exited (xinit=%s, state=%s, last page=%s).\n' "$code" "$state" "$last_page" >>/run/lightnas-installer-x.log
    publish_graphical_exit "$(graphical_exit_record "$code" "$state" "$last_page")"
    unset LIGHTNAS_GUI_SESSION_STATE
    case "$(classify_graphical_exit "$state")" in
      done) exit 0 ;;
      inspect)
        printf '\nLightNAS: disk installation had started. No automatic retry was made.\n'
        printf 'Redacted session summary: /run/lightnas-installer-last-exit.txt. For local review: /var/log/lightnas-native-install.log.\n'
        if command -v whiptail >/dev/null && [[ -s /var/log/lightnas-native-install.log ]]; then
          whiptail --title 'Installation interrupted; review log before retrying' --textbox /var/log/lightnas-native-install.log 23 85 || true
        fi
        exit 1
        ;;
      keyboard) ;;
    esac
  fi
  printf '\nLightNAS: graphical installer closed before disk work (last page: %s). Using keyboard installer.\n' "${last_page:-unknown}"
  printf 'Redacted session summary (current USB boot): /run/lightnas-installer-last-exit.txt.\n'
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
      if run_keyboard_install "$disk"; then
        whiptail --msgbox 'LightNAS installed. Remove the ISO before rebooting.' 10 70
        exit 0
      else
        result=$?
        [[ "$result" == 2 ]] || whiptail --textbox /run/lightnas-install.log 23 85 || true
      fi
      ;;
  esac
done

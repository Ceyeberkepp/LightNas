#!/usr/bin/env bash
# Qualification only. Never install real LightNAS service definitions here.
set -Eeuo pipefail
[[ $# == 2 && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ $(ps -p 1 -o comm=) == systemd && -n ${RUNNER_TEMP:-} ]]
[[ ! -e /opt/lightnas && ! -e /etc/lightnas && ! -e /var/lib/lightnas ]]
previous=$(realpath -- "$1")
candidate=$(realpath -- "$2")
node=$(realpath -- "$(command -v node)")
runner=$(id -un)
[[ $runner =~ ^[a-z_][a-z0-9_-]*$ && $node =~ ^/[a-zA-Z0-9_./-]+$ ]]
[[ $previous != "$candidate" && -f "$previous/src/server.mjs" && -f "$candidate/src/server.mjs" ]]
umask 077
ulimit -c 0
root=$(mktemp -d "$RUNNER_TEMP/lightnas-managed-switch.XXXXXXXX")
[[ $root =~ ^/[a-zA-Z0-9_./-]+$ ]]
unit="lightnas-qa-switch-${root##*.}.service"
definition="/run/systemd/system/$unit"
boot_unit="${unit%.service}-boot.service"
boot_definition="/run/systemd/system/$boot_unit"
test ! -e "$definition" && test ! -e "$boot_definition"
cleanup() {
  local exit_code=$?
  trap - EXIT
  set +e
  if (( exit_code != 0 )); then sudo journalctl --no-pager -n 80 -u "$unit"; fi
  if [[ -n ${fixture_pid:-} ]]; then kill "$fixture_pid" 2>/dev/null; wait "$fixture_pid" 2>/dev/null; fi
  sudo systemctl stop "$unit" >/dev/null 2>&1
  sudo systemctl stop "$boot_unit" >/dev/null 2>&1
  sudo rm -f -- "$definition" "$boot_definition"
  sudo systemctl daemon-reload
  sudo systemctl reset-failed "$unit" "$boot_unit" >/dev/null 2>&1
  rm -rf -- "$root"
  exit "$exit_code"
}
trap cleanup EXIT

mkdir -p "$root/slots/blue" "$root/slots/green" "$root/data"
copy_release() {
  local source=$1 target=$2
  tar -C "$source" --exclude='./.git' -cf - . | tar -C "$target" -xf -
}
copy_release "$previous" "$root/slots/blue"
ln -s slots/blue "$root/active"
port=$(python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    print(sock.getsockname()[1])
PY
)
openssl req -new -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=LightNAS-fixture \
  -addext subjectAltName=IP:127.0.0.1 -keyout "$root/key.pem" -out "$root/cert.pem" >/dev/null 2>&1
# Use actual bytes from the signed TLS feed, not a candidate checkout copy.
mkdir -m 0700 "$root/payload" "$root/retained"
git -C "$candidate" archive --format=tar --prefix=candidate/ HEAD | tar -xf - -C "$root/payload"
# Only the disposable package declares the successor version. All tracked
# application files come from the exact candidate commit.
jq '.version="0.12.1"' "$root/payload/candidate/package.json" > "$root/fixture-package.json"
mv "$root/fixture-package.json" "$root/payload/candidate/package.json"
tar -C "$root/payload" -czf "$root/fixture-package.tar.gz" candidate
fixture="$candidate/test-support/signed-service-fixture.mjs"
node "$fixture" serve "$root" "$root/fixture-package.tar.gz" > "$root/fixture-feed.log" 2>&1 &
fixture_pid=$!
for ((attempt=0; attempt<80; attempt++)); do
  [[ -s "$root/fixture-manifest-url" ]] && break
  kill -0 "$fixture_pid" || { cat "$root/fixture-feed.log" >&2; exit 1; }
  sleep .1
done
test -s "$root/fixture-manifest-url"
NODE_EXTRA_CA_CERTS="$root/cert.pem" node "$fixture" stage "$root" "$root/slots/green" "${QA_TIER:-community}"
test "$(readlink "$root/active")" = slots/blue
NODE_EXTRA_CA_CERTS="$root/cert.pem" node "$fixture" handoff "$root" "$root/slots/green" "${QA_TIER:-community}"
test "$(readlink "$root/active")" = slots/blue
jq -e '.version == "0.12.1"' "$root/slots/green/package.json" >/dev/null
cmp "$candidate/src/server.mjs" "$root/slots/green/src/server.mjs"
cp -a -- "$candidate/node_modules" "$root/slots/green/node_modules"
kill "$fixture_pid"; wait "$fixture_pid" || true; unset fixture_pid
cat > "$root/runtime.env" <<ENV
HOME=$root/data
NAS_HOST=127.0.0.1
NAS_PORT=$port
NAS_DATA_FILE=$root/data/state.json
LIGHTNAS_TLS_CERT_FILE=$root/cert.pem
LIGHTNAS_TLS_KEY_FILE=$root/key.pem
LIGHTNAS_HOST_SOCKET=$root/data/absent.sock
LIGHTNAS_MIGRATION_RESUME_DIR=$root/data/imports
LIGHTNAS_CATALOG_CACHE_DIR=$root/data/catalog
LIGHTNAS_LICENSE_RECEIPT=$root/data/receipt.json
LIGHTNAS_LICENSE_PUBLIC_KEY_FILE=$root/data/absent-license.pub
LIGHTNAS_LICENSE_SERVER_URL=
LIGHTNAS_CONTROL_CENTER_SUPPORT_URL=
LIGHTNAS_ENTERPRISE_REPORTING=0
ENV
cat > "$root/fixture.service" <<UNIT
[Unit]
Description=Disposable LightNAS release switch fixture

[Service]
Type=exec
User=$runner
WorkingDirectory=$root/active
EnvironmentFile=$root/runtime.env
ExecStart=$node src/server.mjs
NoNewPrivileges=yes
PrivateTmp=yes
TimeoutStopSec=10
UNIT
sudo install -m 0644 "$root/fixture.service" "$definition"
sudo systemctl daemon-reload

export QA_ROOT="$root" QA_UNIT="$unit" QA_PORT="$port"
export QA_PASSWORD="LightNAS-QA-$(openssl rand -hex 18)!"
cat > "$root/verify-service.sh" <<'VERIFY'
#!/usr/bin/env bash
set -euo pipefail
api() {
  local path=$1
  shift
  curl --silent --show-error --noproxy '*' --max-time 3 --cacert "$QA_ROOT/cert.pem" \
    -H 'X-LightNAS-Request: 1' "$@" "https://127.0.0.1:$QA_PORT$path"
}
await_service() {
  local expected=$1 pid
  for ((i=0; i<35; i++)); do
    pid=$(systemctl show --property=MainPID --value "$QA_UNIT")
    if [[ $pid =~ ^[1-9][0-9]*$ ]] && [[ $(readlink -f "/proc/$pid/cwd") == "$expected" ]] &&
      api /api/status --fail >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo 'Fixture service did not boot the expected checkout with trusted HTTPS.' >&2
  return 1
}
login() {
  api /api/login --fail --cookie-jar "$QA_ROOT/$1.cookie" -H 'Content-Type: application/json' --data "$(
    jq -nc --arg username "$1" --arg password "$QA_PASSWORD" '{username:$username,password:$password}'
  )" >/dev/null
}
verify_existing() {
  local expected=$1
  await_service "$expected"
  login owner
  login reader
  api /api/users --fail --cookie "$QA_ROOT/owner.cookie" >/dev/null
  test "$(api /api/users --cookie "$QA_ROOT/reader.cookie" --output /dev/null --write-out '%{http_code}')" = 403
  api /api/license --fail --cookie "$QA_ROOT/owner.cookie" | jq -e --arg id "$(cat "$QA_ROOT/instance")" '.instanceId == $id' >/dev/null
  api '/api/files/download?path=Documents%2Ffixture.txt' --fail --cookie "$QA_ROOT/reader.cookie" --output "$QA_ROOT/downloaded"
  cmp "$QA_ROOT/expected" "$QA_ROOT/downloaded"
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then verify_existing "$1"; fi
VERIFY
source "$root/verify-service.sh"
sudo systemctl start "$unit"
await_service "$root/slots/blue"
api /api/setup --fail -H 'Content-Type: application/json' --data "$(
  jq -nc --arg password "$QA_PASSWORD" '{deviceName:"recovery-fixture",username:"owner",password:$password,timezone:"UTC"}'
)" >/dev/null
login owner
api /api/users --fail --cookie "$root/owner.cookie" -H 'Content-Type: application/json' --data "$(
  jq -nc --arg password "$QA_PASSWORD" '{username:"reader",password:$password,permissions:["files.view.own","files.own"]}'
)" >/dev/null
login reader
printf 'Persist this fixture file across release recovery.\n' > "$root/expected"
api '/api/files?path=Documents%2Ffixture.txt' --fail --cookie "$root/reader.cookie" -X PUT \
  -H 'Content-Type: text/plain' --data-binary @"$root/expected" >/dev/null
api /api/license --fail --cookie "$root/owner.cookie" | jq -er '.instanceId|select(length>0)' > "$root/instance"
verify_existing "$root/slots/blue"

export PYTHONPATH="$candidate/test-support"
cat > "$root/control.py" <<'PY'
import os
from pathlib import Path
import signal
import subprocess
import sys
from signed_release_switch import ReleaseSwitch

root = Path(os.environ['QA_ROOT'])
unit = os.environ['QA_UNIT']
mode = sys.argv[1]

def verify(path):
    if mode == 'boot':
        assert path == root/'slots/blue'
        assert os.readlink(root/'active') == 'slots/blue'
        assert (root/'pending.json').is_file()
        assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit]).strip() == b'0'
        print('PASS boot selected previous slot before starting HTTPS with journal still pending', flush=True)
    action = 'start' if mode == 'boot' else 'restart'
    subprocess.run(['sudo','systemctl',action,unit], check=True, timeout=20)
    subprocess.run(['bash',str(root/'verify-service.sh'),str(path)], check=True,timeout=60)
    if mode == 'interrupt':
        os.kill(os.getpid(), signal.SIGKILL)

switch = ReleaseSwitch(root, verify)
if mode == 'boot':
    assert switch.recover_if_pending() == 'slots/blue'
    assert switch.recover_if_pending() is None
else:
    assert switch.try_candidate('slots/green') == 'slots/green'
PY
set +e
python3 "$root/control.py" interrupt
rc=$?
set -e
test "$rc" = 137
test -f "$root/pending.json"
verify_existing "$root/slots/green"
# Model a cold service start without rebooting the runner. Only the isolated
# boot orchestrator may start the appliance here; it recovers and probes first.
sudo systemctl stop "$unit"
test "$(systemctl show --property=MainPID --value "$unit")" = 0
test "$(readlink "$root/active")" = slots/green
python=$(realpath -- "$(command -v python3)")
printf 'QA_ROOT=%s\nQA_UNIT=%s\nQA_PORT=%s\nQA_PASSWORD=%s\nPYTHONPATH="%s"\n' \
  "$QA_ROOT" "$QA_UNIT" "$QA_PORT" "$QA_PASSWORD" "$PYTHONPATH" > "$root/boot.env"
cat > "$root/boot.service" <<UNIT
[Unit]
Description=Disposable LightNAS boot recovery fixture

[Service]
Type=oneshot
User=$runner
EnvironmentFile=$root/boot.env
ExecStart=$python -B $root/control.py boot
TimeoutStartSec=120
UNIT
sudo install -m 0644 "$root/boot.service" "$boot_definition"
sudo systemctl daemon-reload
sudo systemctl start "$boot_unit"
sudo journalctl --no-pager -u "$boot_unit" | grep -F 'PASS boot selected previous slot before starting HTTPS with journal still pending'
test ! -e "$root/pending.json"
verify_existing "$root/slots/blue"
python3 "$root/control.py" commit
sudo systemctl restart "$unit"
verify_existing "$root/slots/green"
echo 'PASS managed HTTPS update, killed updater, independent recovery, and normal commit; original identity, roles and bytes preserved.'

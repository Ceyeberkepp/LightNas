"""Real one-click LDS mount lifecycle test on an isolated GitHub Linux runner."""
import json
import os
import pwd
import socket
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import lds_mount_control as control


def run(*args, **kwargs):
    return subprocess.run(args, check=True, timeout=35, text=True, **kwargs)


def controlled_operation():
    operation = sys.argv[2]
    request = {"operation": operation}
    if operation == "mount":
        request["binding"] = sys.argv[3]
    if os.readlink("/proc/self/ns/mnt") == os.readlink("/proc/1/ns/mnt"):
        raise AssertionError("test host agent is not in a separate mount namespace")
    result = control.change(request)
    print(json.dumps(result))


def fixture():
    # This script installs fixed paths/units only on a disposable hosted job.
    assert os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    assert os.geteuid() == 0
    runtime_config = Path("/etc/lightnas/runtime.env")
    unit = Path("/etc/systemd/system") / control.UNIT
    client = Path(control.CLIENT)
    assert not any(os.path.lexists(p) for p in (runtime_config, unit, client, control.REQUEST, Path(control.TARGET).parent))
    assert stat.S_ISCHR(os.stat("/dev/fuse").st_mode)
    node_bin = str(Path(sys.argv[1]).resolve().parent)
    env = dict(os.environ, PATH=node_bin + ":/usr/sbin:/usr/bin:/sbin:/bin")
    account = pwd.getpwnam("lightnas")
    replicas = []
    cluster_script = str(ROOT / "scripts/lds-cluster.sh")
    runuser = ("/usr/sbin/runuser", "-u", "lightnas", "--")

    def controller(op, *args):
        return run("systemd-run", "--quiet", "--pipe", "--wait", "--collect", "--property=PrivateTmp=yes",
                   "/usr/bin/python3", __file__, "control", op, *args, capture_output=True)

    with tempfile.TemporaryDirectory(prefix="lds-managed-smoke-") as lab_path:
        lab = Path(lab_path)
        lab.chmod(0o755)
        ca = lab / "ca.pem"
        ca_key = lab / "ca.key"
        def ssl(*args):
            return run("openssl", *args, capture_output=True).stdout.strip()
        ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=LDS Smoke CA",
            "-keyout", str(ca_key), "-out", str(ca))

        def identity(name):
            directory = lab / name
            directory.mkdir(mode=0o700)
            key, cert, csr = (directory / p for p in ("key.pem","cert.pem","client.csr"))
            ssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1",
                "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", str(key), "-out", str(csr))
            ssl("x509", "-req", "-in", str(csr), "-CA", str(ca), "-CAkey", str(ca_key), "-CAcreateserial",
                "-days", "1", "-copy_extensions", "copy", "-out", str(cert))
            (directory / "ca.pem").write_bytes(ca.read_bytes())
            os.chown(directory, account.pw_uid, account.pw_gid)
            for child in directory.iterdir():
                child.chmod(0o600)
                os.chown(child, account.pw_uid, account.pw_gid)
            return directory, ssl("x509", "-in", str(cert), "-noout", "-sha256", "-fingerprint").split("=",1)[1]

        def configure(state, data):
            dest = state / "cluster.json"
            dest.write_text(json.dumps({"version":1,"cluster":"managed-smoke",**data}))
            dest.chmod(0o600)
            os.chown(dest, account.pw_uid, account.pw_gid)

        try:
            before = run("/usr/bin/sha256sum", "/etc/apparmor.d/fusermount3", capture_output=True).stdout if Path("/etc/apparmor.d/fusermount3").is_file() else None
            run("/bin/bash", str(ROOT / "scripts/install-lds-mount-client.sh"), "amd64")
            run("/bin/bash", str(ROOT / "scripts/prepare-lds-mountpoint.sh"))
            state, owner_pin = identity("namespace")
            peers = []
            for i in range(3):
                name = f"replica{i}"
                directory, fp = identity(name)
                with socket.socket() as sock:
                    sock.bind(("127.0.0.1",0))
                    port = sock.getsockname()[1]
                configure(directory, {"mode":"replica","bind":"127.0.0.1","port":port,"allowedFingerprints":[owner_pin]})
                replica = subprocess.Popen((*runuser, "/bin/bash", cluster_script, str(directory), "serve"), env=env)
                replicas.append(replica)
                for retry in range(50):
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                            break
                    except OSError:
                        if replica.poll() is not None or retry == 49:
                            raise RuntimeError(f"{name} did not start")
                        time.sleep(0.1)
                peers.append({"id":name,"domain":name,"url":f"https://127.0.0.1:{port}","fingerprint":fp})
            configure(state, {"mode":"namespace","peers":peers})
            run(*runuser, "/bin/bash", cluster_script, str(state), "init", env=env)
            binding = (state / "cluster.binding").read_text().strip()

            runtime_config.parent.mkdir(mode=0o755, exist_ok=True)
            runtime_config.write_text(f"LIGHTNAS_LDS_STATE_DIR={state}\nPATH={env['PATH']}\n")
            run("/bin/bash", str(ROOT / "scripts/setup-lds-managed-mount.sh"), "--install-unit")
            run("systemctl", "daemon-reload")
            assert json.loads(controller("mount", binding).stdout)["state"] == "mounted"
            target = Path(control.TARGET)
            run(*runuser, "/bin/bash", "-ceu",
                'printf "managed smoke" > "$1/persist.txt"; '
                'printf " append" >> "$1/persist.txt"; '
                'test "$(cat "$1/persist.txt")" = "managed smoke append"', "_", str(target))
            mount_pid = run("systemctl", "show", "--property=MainPID", "--value", control.UNIT,
                            capture_output=True).stdout.strip()
            assert int(mount_pid) > 1
            run(*runuser, sys.argv[1], str(ROOT / "test" / "lds-license-mount-continuity.mjs"), str(target), env=env)
            assert control.mounted() == "mounted"
            assert run("systemctl", "show", "--property=MainPID", "--value", control.UNIT,
                       capture_output=True).stdout.strip() == mount_pid
            holder = subprocess.Popen((*runuser, "/bin/bash", "-c", 'cd "$1" && echo ready && exec sleep 20', "_", str(target)),
                                      stdout=subprocess.PIPE, text=True)
            try:
                assert holder.stdout.readline().strip() == "ready"
                try:
                    controller("unmount")
                except subprocess.CalledProcessError as exc:
                    assert "Close open files" in exc.stderr, exc.stderr
                else:
                    raise AssertionError("busy mount was unmounted")
                assert control.mounted() == "mounted"
            finally:
                holder.terminate()
                holder.wait(timeout=8)
            assert json.loads(controller("unmount").stdout)["state"] == "unmounted"
            assert json.loads(controller("mount", binding).stdout)["state"] == "mounted"
            result = run(*runuser, "cat", str(target / "persist.txt"), capture_output=True)
            assert result.stdout == "managed smoke append"
            assert json.loads(controller("unmount").stdout)["state"] == "unmounted"
            if before is not None:
                assert before == run("/usr/bin/sha256sum", "/etc/apparmor.d/fusermount3", capture_output=True).stdout
            print("PASS: One-click client, managed append, busy refusal and remount persistence")
        finally:
            subprocess.run(["journalctl", "-u", control.UNIT, "--no-pager", "-n", "60"], check=False, timeout=10)
            if control.mounted() == "mounted":
                subprocess.run([*runuser, "fusermount3", "-u", control.TARGET], check=False, timeout=10)
            subprocess.run(["systemctl", "stop", control.UNIT], check=False, timeout=30)
            for replica in replicas:
                replica.terminate()
                replica.wait(timeout=10)
            unit.unlink(missing_ok=True)
            runtime_config.unlink(missing_ok=True)
            client.unlink(missing_ok=True)
            if control.mounted() == "unmounted":
                for directory in (Path(control.TARGET), Path(control.TARGET).parent):
                    if directory.is_dir():
                        directory.rmdir()
            subprocess.run(["systemctl", "daemon-reload"], check=False, timeout=15)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "control":
        controlled_operation()
    else:
        fixture()

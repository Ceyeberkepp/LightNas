import ast
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "lightnas-host-agent.py"

class ContainerImageArchitectureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.probe = Mock(return_value=Mock(returncode=0))
        env = {"Path": Path, "os": os, "native_debian_arch": lambda: "amd64",
               "subprocess": Mock(run=self.probe)}
        tree = ast.parse(SOURCE.read_text())
        functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in {"guest_path", "verify_guest_architecture"}]
        exec(compile(ast.Module(body=functions, type_ignores=[]), str(SOURCE), "exec"), env)
        self.verify = env["verify_guest_architecture"]
        self.guest_path = env["guest_path"]
        (self.root / "usr/bin").mkdir(parents=True)
        (self.root / "usr/sbin").mkdir()
        (self.root / "bin").symlink_to("/usr/bin")
        (self.root / "usr/bin/sh").symlink_to("dash")
        self.elf("usr/bin/dash", 62)
        self.elf("usr/sbin/chpasswd", 62)
    def elf(self, name, machine):
        header = bytearray(20)
        header[:6] = b"\x7fELF\x02\x01"
        header[18:20] = machine.to_bytes(2,"little")
        (self.root / name).write_bytes(header)
    def test_native_image_exec_probe(self):
        self.verify(self.root)
        self.probe.assert_called_once()
    def test_foreign_password_tool_rejected_before_exec(self):
        self.elf("usr/sbin/chpasswd", 183)
        with self.assertRaisesRegex(RuntimeError, "arm64, but LightNAS is amd64"):
            self.verify(self.root)
        self.probe.assert_not_called()
    def test_guest_absolute_symlink_confined(self):
        self.assertEqual(self.guest_path(self.root, "/bin/sh"), self.root / "usr/bin/dash")
        (self.root / "escape").symlink_to("../../etc/passwd")
        with self.assertRaisesRegex(RuntimeError, "escapes"):
            self.guest_path(self.root,"/escape")
    def test_incomplete_or_damaged_image(self):
        self.probe.return_value = Mock(returncode=1, stderr="Exec format error")
        with self.assertRaisesRegex(RuntimeError, "cannot execute on amd64"):
            self.verify(self.root)
        (self.root / "usr/sbin/chpasswd").unlink()
        with self.assertRaisesRegex(RuntimeError, "missing password tool"):
            self.verify(self.root)

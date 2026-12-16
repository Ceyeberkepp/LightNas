import importlib.util
import os
from pathlib import Path
import subprocess
import sys
from types import ModuleType, SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location("guided", SCRIPTS / "lightnas-guided-installer.py")
GUIDED = importlib.util.module_from_spec(SPEC)
try:
    import tkinter
except ModuleNotFoundError as exc:
    if exc.name not in ("tkinter", "_tkinter"):
        raise
    # Core qualification has no Tk. These tests never create widgets; the
    # only dialog methods used are patched per test. The ISO job still
    # separately tests real Tk navigation with Xvfb.
    tkinter = ModuleType("tkinter")
    tkinter.ttk = SimpleNamespace()
    tkinter.messagebox = SimpleNamespace(**{
        name: Mock(side_effect=AssertionError("unexpected real dialog: " + name))
        for name in ("askyesno", "showerror", "showwarning")
    })
    with patch.dict(sys.modules, {"tkinter": tkinter}):
        SPEC.loader.exec_module(GUIDED)
else:
    SPEC.loader.exec_module(GUIDED)


class GraphicalSessionTest(unittest.TestCase):
    def test_clean_exit_or_diagnostic_branch_is_based_on_lifecycle(self):
        shell = SCRIPTS / "lightnas-native-wizard.sh"
        for event, action in (("", "keyboard"), ("rescue", "keyboard"),
                              ("cancelled", "done"), ("completed", "done"),
                              ("started", "inspect"), ("failed", "inspect")):
            with self.subTest(event=event):
                result = subprocess.check_output(
                    ["bash", "-c", 'source "$1"; classify_graphical_exit "$2"', "test", shell, event],
                    text=True)
                self.assertEqual(result.strip(), action)

    def test_phase_marker_is_private_and_atomic(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "outcome"
            with patch.dict(os.environ, {"LIGHTNAS_GUI_SESSION_STATE": str(marker)}):
                GUIDED.record_gui_outcome("started")
                self.assertEqual(marker.read_text(), "started\n")
                self.assertEqual(marker.stat().st_mode & 0o777, 0o600)
                GUIDED.record_gui_outcome("completed")
                self.assertEqual(marker.read_text(), "completed\n")
                self.assertEqual(list(Path(tmp).iterdir()), [marker])

    def test_only_confirmed_install_starts_and_marker_failure_blocks_it(self):
        wizard = object.__new__(GUIDED.Wizard)
        wizard.install_running = False
        wizard.step = 5
        wizard.validate = Mock(return_value=True)
        wizard.disk = Mock()
        wizard.disk.get.return_value = "/dev/disposable-fixture"
        wizard.render = Mock()
        wizard.run_install = Mock()
        with patch.object(GUIDED.messagebox, "askyesno", return_value=False), \
                patch.object(GUIDED, "record_gui_outcome") as mark:
            wizard.next()
            mark.assert_not_called()
            wizard.run_install.assert_not_called()
        with patch.object(GUIDED.messagebox, "askyesno", return_value=True), \
                patch.object(GUIDED.messagebox, "showerror"), \
                patch.object(GUIDED, "record_gui_outcome", side_effect=OSError):
            wizard.next()
            wizard.run_install.assert_not_called()
            self.assertEqual(wizard.step, 5)
        with patch.object(GUIDED.messagebox, "askyesno", return_value=True), \
                patch.object(GUIDED, "record_gui_outcome") as mark:
            wizard.run_install.side_effect = lambda _: mark.assert_called_once_with("started")
            wizard.next()
            wizard.run_install.assert_called_once_with("CONFIRM_ERASE:/dev/disposable-fixture")

    def test_cancellation_does_not_clear_a_disk_started_marker(self):
        wizard = object.__new__(GUIDED.Wizard)
        wizard.install_running = True
        wizard.step = 6
        wizard.root = Mock()
        with patch.object(GUIDED.messagebox, "showwarning"), \
                patch.object(GUIDED, "record_gui_outcome") as mark:
            wizard.cancel()
            mark.assert_not_called()
            wizard.root.destroy.assert_not_called()


if __name__ == "__main__":
    unittest.main()

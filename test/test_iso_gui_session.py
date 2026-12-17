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

    def test_default_and_explicit_keyboard_boot_mode_are_distinct(self):
        shell = SCRIPTS / "lightnas-native-wizard.sh"
        for args, expected in (("quiet lightnas.installer=1", "graphical"),
                               ("lightnas.installer=1 lightnas.installer_ui=keyboard", "keyboard"),
                               ("lightnas.installer_ui=keyboard-other", "graphical")):
            answer = subprocess.check_output(
                ["bash", "-c", 'source "$1"; installer_ui_from_cmdline "$2"', "test", shell, args],
                text=True)
            self.assertEqual(answer.strip(), expected)

    def test_keyboard_install_requires_valid_identity_and_explicit_erase(self):
        shell = SCRIPTS / "lightnas-native-wizard.sh"
        fixture = r'''
source "$1"
stage=$2
fixture=$3
whiptail() {
  case "$*" in
    *"--inputbox Administrator username"*) printf "%s" 'fixtureuser' >&2 ;;
    *"--inputbox Hostname"*) printf "%s" 'fixturebox' >&2 ;;
    *"--passwordbox Password"*) printf "%s" 'fixture-only-password' >&2 ;;
    *"--passwordbox Confirm password"*)
      case "$stage" in invalid) printf "%s" 'mismatch' >&2 ;; *) printf "%s" 'fixture-only-password' >&2 ;; esac ;;
    *"--yesno"*) test "$stage" != cancel ;;
    *"--msgbox"*) return 0 ;;
    *) return 99 ;;
  esac
}
mktemp() { command mktemp "$fixture/password.XXXXXXXX"; }
native_install_disk() {
  test "$1" = /dev/disposable-fixture || return 91
  test "$LIGHTNAS_ERASE_CONFIRM" = "CONFIRM_ERASE:$1" || return 92
  test "$LIGHTNAS_INSTALL_ADMIN" = fixtureuser || return 93
  test "$LIGHTNAS_INSTALL_HOSTNAME" = fixturebox || return 94
  test "$(stat -c %a "$LIGHTNAS_INSTALL_PASSWORD_FILE")" = 600 || return 95
  test "$(cat "$LIGHTNAS_INSTALL_PASSWORD_FILE")" = fixture-only-password || return 96
  printenv pw >/dev/null && return 97
  echo started >"$fixture/native-called"
}
run_keyboard_install /dev/disposable-fixture "$fixture/install.log"
'''
        for case, expected in (("invalid", 2), ("cancel", 2), ("accept", 0)):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                result = subprocess.run(["bash", "-c", fixture, "test", shell, case, tmp],
                                        text=True, capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertEqual((Path(tmp) / "native-called").exists(), case == "accept")
                self.assertEqual(list(Path(tmp).glob("password.*")), [])
                self.assertNotIn("fixture-only-password", result.stdout + result.stderr)

    def test_graphical_page_evidence_never_stores_form_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / "outcome"
            with patch.dict(os.environ, {"LIGHTNAS_GUI_SESSION_STATE": str(marker)}):
                GUIDED.record_gui_page("Administrator")
                GUIDED.record_gui_page("not an installer page")
                self.assertEqual(marker.with_name("page").read_text(), "Administrator\n")
                self.assertFalse(marker.exists())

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

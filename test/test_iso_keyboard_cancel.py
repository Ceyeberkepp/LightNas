from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, call

RUN = runpy.run_path(str(Path(__file__).with_name("iso-qemu-gui-dwell.py")))

class KeyboardCancelTest(unittest.TestCase):
    def test_after_password_entry_only_cancel_is_sent(self):
        ui = Mock()
        RUN["keyboard_cancel_before_erase"](ui)
        calls = ui.mock_calls
        challenge = calls.index(call.wait("masked password verification", "Confirm password", scale=2))
        self.assertEqual(calls[challenge+1:], [call.key("esc"),
            call.wait("installer menu after cancellation", "Select next step", scale=2)])

    def test_no_selection_if_disposable_target_is_missing(self):
        ui = Mock()
        ui.wait.side_effect = [None, RuntimeError("fixture disk absent")]
        with self.assertRaisesRegex(RuntimeError, "fixture disk absent"):
            RUN["keyboard_cancel_before_erase"](ui)
        self.assertEqual(ui.key.call_args_list, [call("down"), call("ret")])

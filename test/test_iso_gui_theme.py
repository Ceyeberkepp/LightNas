import importlib.util
import sys
from types import ModuleType, SimpleNamespace
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

path = Path(__file__).resolve().parents[1] / 'scripts/lightnas-guided-installer.py'
spec = importlib.util.spec_from_file_location('guided_installer', path)
wizard = importlib.util.module_from_spec(spec)
try:
    import tkinter
except ModuleNotFoundError as exc:
    if exc.name not in ("tkinter", "_tkinter"):
        raise
    # These contrast tests mock the widget constructor. The ISO smoke
    # separately renders the real Tk controls and drives pointer input.
    tkinter = ModuleType("tkinter")
    tkinter.Label = Mock(side_effect=AssertionError("unmocked widget in theme fixture"))
    tkinter.Button = Mock(side_effect=AssertionError("unmocked widget in theme fixture"))
    tkinter.ttk = SimpleNamespace()
    tkinter.messagebox = SimpleNamespace()
    with patch.dict(sys.modules, {"tkinter": tkinter}):
        spec.loader.exec_module(wizard)
else:
    spec.loader.exec_module(wizard)

def luminance(color):
    srgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in srgb]
    return sum(x * weight for x, weight in zip(linear, (0.2126, 0.7152, 0.0722)))

def contrast(a, b):
    lo, hi = sorted((luminance(a), luminance(b)))
    return (hi + 0.05) / (lo + 0.05)

class InstallerThemeTest(unittest.TestCase):
    def test_titles_and_default_labels_follow_theme_toggles(self):
        for theme in ('light', 'dark', 'light'):
            with self.subTest(theme=theme):
                wizard.set_theme(theme)
                parent = Mock()
                parent.cget.return_value = wizard.BG
                with patch.object(wizard.tk, 'Label') as label:
                    wizard.Wizard.label(parent, 'Installation Summary', 23, True)
                    args = label.call_args.kwargs
                    self.assertEqual(args['fg'], wizard.LIGHT)
                    self.assertGreaterEqual(contrast(args['fg'], args['bg']), 4.5)

    def test_warning_text_is_readable_in_both_modes(self):
        for theme in ('light', 'dark'):
            with self.subTest(theme=theme):
                wizard.set_theme(theme)
                self.assertGreaterEqual(contrast(wizard.WARNING, wizard.PANEL), 4.5)
                self.assertGreaterEqual(contrast(wizard.WARNING, wizard.BG), 4.5)


    def test_accent_button_labels_are_readable_in_both_themes(self):
        for theme in ('light', 'dark', 'light'):
            with self.subTest(theme=theme):
                wizard.set_theme(theme)
                with patch.object(wizard.tk, 'Button') as button:
                    wizard.Wizard.button(Mock(), 'Save plan', Mock(), accent=True)
                    args = button.call_args.kwargs
                    self.assertGreaterEqual(contrast(args['fg'], args['bg']), 4.5)
                    self.assertGreaterEqual(
                        contrast(args['activeforeground'], args['activebackground']), 4.5)

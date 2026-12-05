import ast
import unittest
from pathlib import Path
from unittest.mock import Mock
SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "lightnas-host-agent.py"
class CreationOutcomeTests(unittest.TestCase):
 def helper(self, states, outcomes):
  tree=ast.parse(SOURCE.read_text())
  fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=="start_created_container")
  run=Mock(side_effect=outcomes)
  env={"run":run,"lxc_state":Mock(side_effect=states),"time":Mock()}
  exec(compile(ast.Module(body=[fn],type_ignores=[]),str(SOURCE),"exec"),env)
  return env["start_created_container"],run
 def test_failed_command_but_running_guest_is_success(self):
  start,run=self.helper(["running"],[RuntimeError("late start result")])
  self.assertIsNone(start("cloud"));self.assertEqual(run.call_count,1)
 def test_stopped_guest_retries_once(self):
  start,run=self.helper(["stopped","running"],[RuntimeError("first start failed"),""])
  self.assertIsNone(start("cloud"));self.assertEqual(run.call_count,2)
 def test_stopped_guest_after_retry_is_warning(self):
  start,run=self.helper(["stopped","stopped"],[RuntimeError("first"),RuntimeError("second")])
  self.assertIn("created and verified",start("cloud"));self.assertEqual(run.call_count,2)
 def test_unknown_state_does_not_launch_second_boot(self):
  start,run=self.helper(["unknown"],[RuntimeError("unknown")])
  self.assertIn("unknown",start("cloud"));self.assertEqual(run.call_count,1)

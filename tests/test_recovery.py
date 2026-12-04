import importlib.util
from pathlib import Path
import json
import subprocess
import unittest
from unittest.mock import patch, Mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("recovery_plugin", ROOT / "__init__.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)

RID = "synthetic-receipt"
SEND = {"action": "send", "request_id": RID, "text": "authorized fixture"}
UNCERTAIN = {"success": False, "status": "uncertain", "request_id": RID}
SENT = {"success": True, "status": "sent", "request_id": RID}

class RecoveryTests(unittest.TestCase):
    def invoke(self, args=SEND):
        return plugin._deliver("node", {}, ROOT, "fixture", args)

    def test_confirmed_send_does_not_reconcile(self):
        with patch.object(plugin, "_run_engine", return_value=SENT) as run:
            self.assertEqual(self.invoke(), SENT)
            self.assertEqual(run.call_count, 1)

    def test_uncertain_send_reconciles_same_receipt_without_resend(self):
        with patch.object(plugin, "_run_engine", side_effect=[UNCERTAIN, SENT]) as run:
            self.assertEqual(self.invoke(), {**SENT, "reconciled": True})
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args_list[0].args[4], SEND)
            self.assertEqual(run.call_args_list[1].args[4], {"action": "reconcile", "request_id": RID})
            self.assertLessEqual(run.call_args_list[1].args[5], 115)

    def test_unknown_send_reconciles_same_receipt(self):
        unknown = {**UNCERTAIN, "status": "unknown"}
        with patch.object(plugin, "_run_engine", side_effect=[unknown, SENT]) as run:
            self.assertTrue(self.invoke()["reconciled"])
            self.assertEqual(run.call_args_list[1].args[4]["action"], "reconcile")

    def test_unresolved_recovery_preserves_original_outcome(self):
        for result in (UNCERTAIN, {"success": False, "status": "error"}, {**SENT, "request_id": "other"}):
            with patch.object(plugin, "_run_engine", side_effect=[UNCERTAIN, result]) as run:
                self.assertEqual(self.invoke(), UNCERTAIN)
                self.assertEqual(run.call_count, 2)

    def test_errors_and_read_only_operations_do_not_retry(self):
        for args, result in ((SEND, {"success": False, "status": "error"}),
                             ({"action": "reconcile", "request_id": RID}, UNCERTAIN),
                             ({"action": "status", "request_id": RID}, UNCERTAIN)):
            with patch.object(plugin, "_run_engine", return_value=result) as run:
                self.assertEqual(self.invoke(args), result)
                self.assertEqual(run.call_count, 1)

    def test_recovery_respects_total_budget(self):
        with patch.object(plugin.time, "monotonic", side_effect=[0, 110]), patch.object(plugin, "_run_engine", side_effect=[UNCERTAIN, SENT]) as run:
            self.assertTrue(self.invoke()["success"])
            self.assertEqual(run.call_args_list[1].args[5], 40)
        with patch.object(plugin.time, "monotonic", side_effect=[0, 140]), patch.object(plugin, "_run_engine", return_value=UNCERTAIN) as run:
            self.assertEqual(self.invoke(), UNCERTAIN)
            self.assertEqual(run.call_count, 1)

    def test_worker_timeout_and_mismatched_receipt_are_unknown(self):
        with patch.object(plugin.subprocess, "run", side_effect=subprocess.TimeoutExpired("node", 5)):
            result = plugin._run_engine("node", {}, ROOT, "fixture", SEND, 5)
            self.assertEqual(result["status"], "unknown")
        with patch.object(plugin.subprocess, "run", return_value=Mock(stdout=json.dumps({**SENT, "request_id": "other"}))):
            result = plugin._run_engine("node", {}, ROOT, "fixture", SEND, 5)
            self.assertEqual(result["status"], "unknown")

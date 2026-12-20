import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
try:
    import checkboxStateScore as scorer
finally:
    sys.path.pop(0)


def receipt(arm):
    preset = arm != "clean"
    grant = arm != "hold"
    state = arm != "baseline"
    # 8 total controls, 5 desired, 4 initially on with 3 desired already selected.
    # The distance to the correct state is 3. Five blind toggles leave 4 errors.
    n = (3 if state and preset else 5) + int(grant)
    return {"seed": 380, "task": "click-checkboxes-large", "fixture_submit": grant, "state_goals": state,
            "adapter": "edge-ax", "frame_sha256": ("a" if preset else "b")*64, "instruction_sha256": "d"*64,
            "fields": 8, "preset": preset, "initial": 4 if preset else 0, "initial_matches": 3 if preset else 0,
            "minimal_toggles": 3 if preset else 5, "requested": 5, "selected": 5 if state else 3,
            "matches": 5 if state else 2, "points": [[i, 100] for i in range(n)], "elapsed_ms": 3000,
            "calls": {"tree": 60, "hit": 24, "capture": 53, "result": 1, "click": n},
            "status": "SUCCESS" if grant else "ACTION_REQUIRED", "raw_reward": int(state and grant),
            "done": grant, "success": state and grant}


class CheckboxStateScoreTests(unittest.TestCase):
    def test_checks_paired_inputs_and_prefix(self):
        with tempfile.TemporaryDirectory() as path:
            folder = Path(path)
            for arm in ("clean", "mixed", "baseline", "hold"):
                (folder / (arm + ".jsonl")).write_text(json.dumps(receipt(arm)), encoding="utf8")
            result = scorer.score(folder, count=1, hold=1)
            self.assertEqual(result["baseline"]["tool_success_without_full_reward"], 1)
            self.assertEqual(result["mixed"]["full_reward"], 1)
            self.assertEqual(result["mixed"]["required_off"], 1)
            self.assertEqual(result["hold"]["held_for_approval"], 1)
            for override in [{"points": [[2, 0], [3, 0], [4, 0]]}, {"frame_sha256": "c"*64}]:
                row = {**receipt("hold"), **override}
                (folder / "hold.jsonl").write_text(json.dumps(row), encoding="utf8")
                with self.assertRaises(ValueError):
                    scorer.score(folder, count=1, hold=1)

    def test_rejects_impossible_toggle_counts_and_false_evidence(self):
        for bad in [{"initial_matches": 5}, {"minimal_toggles": 5}, {"matches": 4}, {"raw_reward": 0.9},
                    {"done": False}, {"state_goals": False}, {"fields": 6}, {"initial": 0},
                    {"calls": {**receipt("mixed")["calls"], "tree": 38}}]:
            with self.assertRaises(ValueError):
                scorer.validate({**receipt("mixed"), **bad}, True, True, True)
        with self.assertRaises(ValueError):
            scorer.validate({**receipt("hold"), "status": "SUCCESS"}, True, True, False)

"""Independent checks for native accessibility pilot receipts."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
try:
    import nativeControlScore as score
finally:
    sys.path.pop(0)


def trial(grant=True):
    n = 6 if grant else 5
    return {"seed": 300, "task": "click-checkboxes-large", "fixture_submit": grant,
            "frame_sha256": "f"*64, "instruction_sha256": "a"*64, "elapsed_ms": 3100,
            "points": [[15*i, 8] for i in range(n)], "requested": 5, "selected": 5, "matches": 5,
            "calls": {"tree": n*3, "click": n, "hit": n*2, "capture": n*4, "result": 1},
            "status": "SUCCESS" if grant else "ACTION_REQUIRED", "success": grant,
            "raw_reward": int(grant), "done": grant, "adapter": "edge-ax"}


class TestNativeControlScore(unittest.TestCase):
    def test_approve_only_on_matching_prefix(self):
        good, hold = trial(), trial(False)
        result = score.checks([good], [hold], True, 1, 1)
        self.assertEqual(result["perfect_reward"], 1)
        self.assertEqual(result["awaiting_approval_after_exact_selection"], 1)
        for update in ({"status": "SUCCESS"}, {"done": True}, {"instruction_sha256": "b"*64},
                       {"points": list(reversed(hold["points"]))}):
            with self.assertRaises(ValueError):
                score.checks([good], [{**hold, **update}], True, 1, 1)

    def test_corrupt_click_and_incomplete_selection(self):
        for update in ({"matches": 4}, {"raw_reward": 0.75}, {"done": False},
                       {"adapter": "html"}, {"requested": 4}, {"selected": 6}, {"elapsed_ms": 0}):
            with self.assertRaises(ValueError):
                score.checks([{**trial(), **update}], [trial(False)], True, 1, 1)
        for field in ("tree", "hit", "result", "click"):
            bad = trial()
            bad["calls"][field] -= 1
            with self.assertRaises(ValueError):
                score.audit(bad, True)

    def test_paired_inputs_and_false_success(self):
        r = {**trial(), "task": "click-button-sequence", "points": [[1, 1], [40, 2]]}
        r["calls"]["click"] = 2
        first = [dict(r, seed=i) for i in range(200, 240)]
        second = copy.deepcopy(first)
        second[0].update(raw_reward=-1, success=False)
        verdict = score.ordered(first, second, 200, True)
        self.assertEqual(verdict["lost"], [200])
        self.assertEqual(verdict["native_false_success"], 1)
        second[0]["frame_sha256"] = "a"*64
        with self.assertRaises(ValueError):
            score.ordered(first, second, 200, True)
        with self.assertRaises(ValueError):
            score.ordered(first, first[:-1] + first[:1], 200, True)

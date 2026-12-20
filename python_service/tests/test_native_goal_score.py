from pathlib import Path
import json
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
try:
    import nativeGoalScore as scorer
finally:
    sys.path.pop(0)


def row(task, seed, hold=False):
    return {"task": task, "seed": seed, "mode": "native_goal", "adapter": "edge-ax", "split": "test",
            "fixture_submit": not hold, "digest": "a" * 64, "frame_sha256": "b" * 64, "instruction": "Click Next.",
            "browser": "test", "points": [] if hold else [[2, 9]], "calls": {"tree": 2, "result": 1} if hold else
            {"tree": 2, "result": 1, "click": 1, "hit": 2}, "elapsed_ms": 500, "done": not hold,
            "raw_reward": 0 if hold else 1, "success": not hold, "phase": "acting" if hold else "achieved",
            "status": "ACTION_REQUIRED" if hold else "SUCCESS"}


class TestGoalScore(unittest.TestCase):
    def read(self, records):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "episodes.jsonl"
            p.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="ascii")
            return scorer.read(p, False, "a" * 64, general=True)

    def test_requires_original_inputs_and_complete_disjoint_episode_keys(self):
        rows = [row("click-checkboxes-large", seed) for seed in range(700, 730)]
        self.assertEqual(len(self.read(rows)), 30)
        for invalid in (rows[:-1], rows + rows[:1], [dict(rows[0], seed=500)] + rows[1:]):
            with self.assertRaises(ValueError):
                self.read(invalid)
        for change in ({"digest": "b" * 64}, {"fixture_submit": False}, {"mode": "other"},
                       {"raw_reward": 0}, {"raw_reward": True}, {"done": False}, {"points": [[2, 320]]},
                       {"calls": {"tree": 2, "result": 1}}, {"phase": "acting"}):
            with self.assertRaises(ValueError):
                self.read([dict(rows[0], **change)] + rows[1:])

    def test_frozen_set_requires_all_nine_tasks_and_fresh_seeds(self):
        rows = [row(task, seed) for task in scorer.TASKS for seed in range(880, 890)]
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "frozen.jsonl"
            p.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="ascii")
            self.assertEqual(len(scorer.read(p, False, "a" * 64, frozen=True)), 90)
            with self.assertRaises(ValueError):
                scorer.read(p, False, "a" * 64)

    def test_counts_failed_dispatches_even_when_the_tool_claims_success(self):
        records = {1: dict(row("click-option", 500), raw_reward=-1, success=False)}
        report = scorer.summarize(records, {})
        self.assertEqual(report["full_reward"], 0)
        self.assertEqual(report["false_success"], 1)
        self.assertEqual(report["unsuccessful_clicks"], 1)

    def test_compare_and_approval_refuse_mismatched_inputs_or_extra_actions(self):
        a, b = row("click-option", 500), row("click-option", 500, True)
        self.assertEqual(scorer.summarize({1: a}, {1: b})["approval"]["exact_stops"], 1)
        for change in ({"points": [[2, 9]]}, {"done": True}, {"status": "FAILED"}, {"instruction": "Another"}):
            with self.assertRaises(ValueError):
                scorer.summarize({1: a}, {1: dict(b, **change)})
        with self.assertRaises(ValueError):
            scorer.compare({"before": {1: a}, "after": {1: dict(a, frame_sha256="c" * 64)}})

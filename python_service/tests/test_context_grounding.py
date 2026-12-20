"""Offline regression tests for the paired visual grounding measurements."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

BENCH = Path(__file__).resolve().parents[2] / "bench"
sys.path.insert(0, str(BENCH))
try:
    import contextGrounding
    import contextGroundingScore as scoring
    import miniWobScore
finally:
    sys.path.pop(0)


def recovery():
    return {"row": 0, "single": [18, 12], "strict": "disagreement", "context": [18, 12],
            "calls": 3, "evidence": "context-agreement", "response_ms": [2, 3, 5], "elapsed": 6}


class TestContextGrounding(unittest.TestCase):
    def test_geometry(self):
        rectangle = {"box_type": "bbox", "box_coordinates": [10.5, 10, 2.5, 5]}
        self.assertTrue(scoring.hit([13, 15], rectangle))
        self.assertFalse(scoring.hit([10, 15], rectangle))
        shape = {"box_type": "polygon", "box_coordinates": [1, 1, 11, 1, 11, 4, 4, 4, 4, 11, 1, 11]}
        self.assertFalse(scoring.hit([8, 8], shape))
        self.assertTrue(scoring.hit([2, 8], shape))

    def test_rejects_unpaired_outputs(self):
        scoring.validate(recovery(), 0, [24, 20])
        for change in ({"row": 1}, {"context": [0, 0]}, {"strict": "refused"}, {"strict": "timeout"},
                       {"strict": [18, 12]}, {"single": "refused"},
                       {"single": [0, 0]}, {"context": [False, 12]}, {"calls": 2},
                       {"elapsed": 4}, {"evidence": "two-views"}, {"response_ms": [2, 5, 3]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                scoring.validate({**recovery(), **change}, 0, [24, 20])
        with self.assertRaises(ValueError):
            scoring.validate(recovery(), 0, [18, 20])

    def test_refusal_is_reported_separately(self):
        name = "OSWorld-G.json"
        header = {"commit": scoring.COMMIT, "images": scoring.IMAGES, "labels": scoring.LABELS[name]}
        rows = [{"image_size": [40, 50], "box_type": "bbox", "box_coordinates": [10, 10, 10, 10]},
                {"image_size": [40, 50], "box_type": "refusal"}]
        with tempfile.TemporaryDirectory() as tmp, patch.object(scoring, "load", return_value=rows):
            log = Path(tmp) / "points.jsonl"
            log.write_text(json.dumps(header) + "\n" + json.dumps(recovery()) + "\n", encoding="utf8")
            with self.assertRaises(ValueError):
                scoring.score(None, log, name)
            with log.open('a', encoding="utf8") as f:
                print(json.dumps({**recovery(), "row": 1}), file=f)
            result = scoring.score(None, log, name)
        self.assertEqual(result["groups"]["visible"]["context"], {"hit": 1})
        self.assertEqual(result["groups"]["refusal"]["context"], {"false_proposal": 1})
        self.assertEqual(result["groups"]["refusal"]["strict"], {"withheld": 1})
        self.assertEqual(result["model_calls"], 6)

    def test_two_click_sequence_checks_emitted_events_against_environment(self):
        row = {"seed": 9, "task": "click-button-sequence", "status": "SUCCESS", "done": True,
               "raw_reward": -1, "success": False, "points": [[20, 10], [31, 10]],
               "frame_sha256": "frame", "instruction_sha256": "query", "calls": {"click": 2, "hit": 4, "tree": 4}}
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "trace"
            f.write_text(json.dumps(row), encoding="utf8")
            result = scoring.sequence_score(f, f, 9, 1)
            self.assertEqual(result["context"]["false_success"], 1)
            self.assertEqual(result["paired"], {"fail->fail": 1})
            for change in ({"success": True}, {"calls": {"click": 2, "hit": 2, "tree": 2}},
                           {"points": [[20, 10]]}):
                f.write_text(json.dumps({**row, **change}), encoding="utf8")
                with self.assertRaises(ValueError):
                    scoring.sequence_score(f, f, 9, 1)

    def test_resume_is_bound_to_predictor_and_complete_pairs(self):
        manifest = {"frozen": "cohort"}
        inputs = [(0, "first task", "not_read.png", [24, 20])]
        with tempfile.TemporaryDirectory() as tmp, patch.object(contextGrounding, "digest", return_value="hash"), \
                patch.object(contextGrounding.subprocess, "Popen") as spawn:
            path = Path(tmp) / "checkpoint"
            contextGrounding.paired_run(path, manifest, [], self.fail)
            header = path.read_text(encoding="utf8")
            path.write_text(header + json.dumps(recovery()) + "\n", encoding="utf8")
            contextGrounding.paired_run(path, manifest, inputs, self.fail)
            with self.assertRaises(ValueError):
                contextGrounding.paired_run(path, {"frozen": "changed"}, inputs, self.fail)
            path.write_text(header + json.dumps({**recovery(), "row": 7}) + "\n", encoding="utf8")
            with self.assertRaises(ValueError):
                contextGrounding.paired_run(path, manifest, inputs, self.fail)
            spawn.assert_not_called()

    def test_visible_categories_are_overlapping(self):
        labels = {"classified": {"text": [{"id": "a"}], "layout": [{"id": "a"}, {"id": "b"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "classification_result.json"
            p.write_text(json.dumps(labels), encoding="utf8")
            tasks = [{"id": "a"}, {"id": "b"}]
            with self.assertRaises(ValueError):
                scoring.classifications(Path(tmp), tasks)
            with patch.object(scoring, "CLASSIFICATIONS", scoring.digest(p)):
                self.assertEqual(scoring.classifications(Path(tmp), tasks), {"a": ["text", "layout"], "b": ["layout"]})

    def test_browser_report_requires_click_and_reward(self):
        rows = [{"task": task, "seed": 17, "click": False, "done": False, "raw_reward": None,
                 "success": False, "withheld": "disagreement", "frame_sha256": task, "instruction_sha256": task}
                for task in miniWobScore.TASKS]
        alt = copy.deepcopy(rows)
        alt[0].update(click=True, done=True, raw_reward=1, success=True, withheld=None, evidence="context-agreement")
        with tempfile.TemporaryDirectory() as tmp:
            original, context = Path(tmp) / "old", Path(tmp) / "new"
            original.write_text("\n".join(map(json.dumps, rows)), encoding="utf8")
            context.write_text("\n".join(map(json.dumps, alt)), encoding="utf8")
            summary = scoring.browser_score(original, context, 17, 1)
            self.assertEqual(summary["context_recoveries"]["matched_disagreement_to_hit"], 1)
            self.assertEqual(summary["groups"]["overall"]["strict"]["success"], 0)
            alt[0]["raw_reward"] = 0
            context.write_text("\n".join(map(json.dumps, alt)), encoding="utf8")
            with self.assertRaises(ValueError):
                scoring.browser_score(original, context, 17, 1)

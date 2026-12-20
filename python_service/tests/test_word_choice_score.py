from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
try:
    import wordChoiceScore as scorer
finally:
    sys.path.pop(0)


def example(seed):
    return dict(task=scorer.TASK, seed=seed, instruction="Choose synonyms of quick", mode="native_goal",
                split="test", adapter="edge-ax", digest="a" * 64, word_choices=True, fixture_submit=True,
                browser="test", frame_sha256="b" * 64, elapsed_ms=100, points=[[4, 6], [3, 9]],
                calls=dict(tree=5, capture=3, hit=5, click=2, result=1),
                done=True, success=True, raw_reward=1, status="SUCCESS", phase="achieved")


class WordChoiceScoring(unittest.TestCase):
    def test_rejects_incomplete_or_wrong_arms(self):
        samples = [example(i) for i in range(1100, 1200)]
        self.assertEqual(len(scorer.validate(samples, "enabled", "a" * 64)), 100)
        for rows in (samples[:-1], samples + samples[:1], [example(500)] + samples[1:]):
            with self.assertRaises(ValueError):
                scorer.validate(rows, "enabled", "a" * 64)
        for change in ({"word_choices": False}, {"fixture_submit": False}, {"digest": "c" * 64},
                       {"raw_reward": True}, {"done": False}, {"points": [[1, 320]]}, {"phase": "acting"}):
            with self.assertRaises(ValueError):
                scorer.validate([dict(samples[0], **change)] + samples[1:], "enabled", "a" * 64)

    def test_partial_reward_is_not_success(self):
        row = dict(example(1100), success=False, raw_reward=0.75)
        stats = scorer.summarize([row])
        self.assertEqual(stats["full_reward"], 0)
        self.assertEqual(stats["false_success"], 1)
        self.assertEqual(stats["unfinished_with_clicks"], 1)

    def test_approval_needs_matching_input_and_exact_prefix(self):
        row = example(1100)
        stop = dict(row, done=False, status="ACTION_REQUIRED", points=row["points"][:-1])
        self.assertEqual(scorer.approval({1: row}, {1: stop})["stopped_before_submit"], 1)
        for change in ({"instruction": "Different"}, {"browser": "other"}, {"frame_sha256": "0" * 64},
                       {"done": True}, {"status": "FAILED"}, {"points": row["points"]}):
            with self.assertRaises(ValueError):
                scorer.approval({1: row}, {1: dict(stop, **change)})

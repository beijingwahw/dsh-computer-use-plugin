"""Independent assertions for paired headless form logs. Standard library only."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import re
import statistics

REGULAR = ("right", "below", "mixed")
STOPS = ("duplicate", "occluded", "wrong-side", "renamed", "swapped", "replacement", "implicit")


def score(rows, start, count):
    if not __debug__ or not 0 < count <= 1000:
        raise ValueError("Assertions and non-empty schedule required")
    expected = {(case, seed, arm)
                for case in (*REGULAR, "preview", *STOPS)
                for seed in range(start, start+count)
                for arm in (("previous", "current") if case in REGULAR else ("current",))}
    observed = {(r["case"], r["seed"], r["arm"]): r for r in rows}
    assert len(observed) == len(rows) and observed.keys() == expected, "Unexpected, missing or repeated trial"
    passes = Counter()
    latency = []
    for key, row in observed.items():
        case, seed, arm = key
        for k in ("instruction", "frame"):
            assert re.fullmatch("[0-9a-f]{64}", row[k]), key
        assert row["order"] == ([1, 0] if seed % 5 < 2 else [0, 1]), key
        assert math.isfinite(row["ms"]) and row["ms"] > 0, key
        assert row["leaked"] is row["resumed"] is False and row["correct_prefix"] is True, key
        regular = arm == "current" and case in REGULAR
        preview = case == "preview"
        writes = 2 if regular else int(case == "swapped")
        clicks = writes + int(case in ("renamed", "replacement"))
        assert row["clicks"] == clicks and row["writes"] == writes, key
        assert row["exact"] is regular and row["untouched"] is (writes == 0), key
        assert row["events"] == row["order"][:writes], key
        assert row["status"] == ("SUCCESS" if regular or preview else "FAILED"), key
        assert (row.get("phase") == "achieved") == regular, key
        if case in REGULAR:
            peer = observed[case, seed, "current"]
            assert all(row[k] == peer[k] for k in ("instruction", "frame", "order")), key
        if regular or preview or clicks:
            report = row["report"]
            assert report["fields"] == 2 and report["complete"] is regular, key
            assert report["writes"] == writes and report["reads"] >= 2, key
            assert report["verified"] == (2 if regular else 0), key
        if regular:
            assert row["decisions"] == 2, key
            latency.append(row["ms"])
        elif preview:
            assert row["positions"] == [["right", True]]*2, key
            assert len(row["decisions"]) == 2, key
            assert all(s["expected_input"] == "type" and s["inferred"] for s in row["decisions"]), key
            peer = observed["implicit", seed, "current"]
            assert all(row[k] == peer[k] for k in ("instruction", "frame")), key
        elif not clicks:
            assert row["summary"] == "No stable text plan." and "report" not in row, key
        else:
            assert report["stopped"], key
        passes[f"{arm}/{case}"] += 1
    return dict(start=start, count=count, records=len(rows), pairs=len(latency),
                exact={arm: sum(int(r["exact"]) for r in rows if r["arm"] == arm and r["case"] in REGULAR)
                       for arm in ("previous", "current")},
                median_current_regular_ms=round(statistics.median(latency), 2),
                read_only_previews=count, expected_stops=len(STOPS)*count, partial_correct_stops=count,
                checked=dict(sorted(passes.items())))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("episodes", type=Path)
    p.add_argument("--start", type=int, default=7100)
    p.add_argument("--count", type=int, default=12)
    args = p.parse_args()
    raw = args.episodes.read_bytes()
    data = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    result = score([json.loads(line) for line in data.splitlines()], args.start, args.count)
    print(json.dumps(dict(sha256=hashlib.sha256(raw).hexdigest(), **result), indent=2))

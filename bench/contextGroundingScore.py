"""Rescore OSWorld-G predictions without an inference service or browser."""
import argparse
from collections import Counter
import json
from math import ceil
from pathlib import Path

from contextGrounding import ARMS, COMMIT, IMAGES, LABELS, digest, load, validate


def hit(point, task):
    x, y = point
    box = task["box_coordinates"]
    if task["box_type"] == "bbox":
        left, top, width, height = box
        return left <= x <= left + width and top <= y <= top + height
    if task["box_type"] != "polygon":
        raise ValueError("Expected a visible target")
    # Count crossings of the rightward ray using the original polygon,
    # including concavities. Never substitute the enclosing rectangle.
    inside = False
    x0, y0 = box[-2:]
    for x1, y1 in zip(box[::2], box[1::2], strict=True):
        if (y0 > y) != (y1 > y):
            inside ^= x < x0 + (x1 - x0) * (y - y0) / (y1 - y0)
        x0, y0 = x1, y1
    return inside


CLASSIFICATIONS = "b116fe57b3c6b97d650159536cb5a0c6a888cf2b1bbab70200a4b3544b545653"


def classifications(data, tasks):
    # Those are overlapping labels. Use them for error analysis after inference,
    # never as input to the model or to the recovery decision.
    path = data / "classification_result.json"
    if digest(path) != CLASSIFICATIONS:
        raise ValueError("Unexpected task classifications")
    by_id = {r["id"]: [] for r in tasks}
    for name, entries in json.loads(path.read_bytes())["classified"].items():
        for entry in entries:
            keys = by_id[entry["id"]]
            if name in keys:
                raise ValueError("Duplicate category assignment")
            keys.append(name)
    if not all(by_id.values()):
        raise ValueError("Incomplete classifications")
    return by_id


def score(data, path, name, categories=False):
    tasks = load(data, name, images=False)
    labels = classifications(data, tasks) if categories else None
    header, *records = map(json.loads, path.read_bytes().splitlines())
    if (len(records) != len(tasks) or header["labels"] != LABELS[name]
            or header["images"] != IMAGES or header["commit"] != COMMIT):
        raise ValueError("Wrong or incomplete cohort")
    groups = {}
    calls, times = Counter(), []
    for i, (task, row) in enumerate(zip(tasks, records, strict=True)):
        validate(row, i, task["image_size"])
        kind = task["box_type"]
        negative = kind == "refusal"
        result = {}
        for arm in ARMS:
            proposal = row[arm]
            if negative:
                result[arm] = "false_proposal" if isinstance(proposal, list) else "withheld"
            elif isinstance(proposal, list):
                result[arm] = "hit" if hit(proposal, task) else "miss"
            else:
                result[arm] = "no_point"
        keys = [kind, "overall"]
        if not negative:
            keys.append("visible")
            if labels is not None:
                keys.extend("visible_" + label for label in labels[task["id"]])
        for key in keys:
            g = groups.setdefault(key, {arm: Counter() for arm in (*ARMS, "strict_to_context", "withheld_by_reason")})
            for arm, label in result.items():
                g[arm][label] += 1
                if isinstance(row[arm], str):
                    g["withheld_by_reason"][arm + "_" + row[arm]] += 1
            g["strict_to_context"][result["strict"] + "->" + result["context"]] += 1
        calls[row["calls"]] += 1
        times.append(row["elapsed"])
    times.sort()
    if labels is not None:
        header["classifications"] = CLASSIFICATIONS
    return {"sha256": digest(path), **header, "groups": groups,
            "calls": {str(k): calls[k] for k in sorted(calls)}, "model_calls": sum(n * c for n, c in calls.items()),
            "elapsed_ms": {"median": times[ceil(.5 * len(times)) - 1], "p95": times[ceil(.95 * len(times)) - 1]}}


def browser_score(strict_path, context_path, start, trials):
    from miniWobScore import compare, read
    # The existing scorer validates all six task identities, seeds and rewards.
    report = compare(strict_path, context_path, start, trials)
    report["strict_sha256"] = report.pop("ocr_sha256")
    report["context_sha256"] = report.pop("vision_sha256")
    for group in report["groups"].values():
        group["strict"] = group.pop("ocr")
        group["context"] = group.pop("vision")
    strict, _ = read(strict_path)
    enhanced, _ = read(context_path)
    additions = Counter()
    for key, row in enhanced.items():
        tag = row.get("evidence")
        if tag not in (None, "two-views", "context-agreement") or (row["click"] and not tag):
            raise ValueError("Invalid vision evidence")
        if tag != "context-agreement":
            continue
        original = strict[key]
        matched = all(original[k] and original[k] == row[k] for k in ("frame_sha256", "instruction_sha256"))
        decision = "hit" if row["success"] else "miss" if row["click"] else "withheld"
        additions[decision] += 1
        if matched and original.get("withheld") == "disagreement":
            additions["matched_disagreement_to_" + decision] += 1
    report["context_recoveries"] = additions
    return report


def sequence_score(strict_path, context_path, start, trials):
    expected = set(range(start, start + trials))
    arms, result = {}, {"seeds": [start, start + trials - 1]}
    for name, path in (("strict", strict_path), ("context", context_path)):
        records = [json.loads(line) for line in path.read_bytes().splitlines()]
        rows = arms[name] = {r["seed"]: r for r in records}
        if len(records) != trials or rows.keys() != expected:
            raise ValueError("Missing or duplicate sequence")
        stats = Counter()
        for r in records:
            n = len(r["points"])
            if (r["task"] != "click-button-sequence" or type(r["done"]) is not bool
                    or n > 2 or r["calls"].get("click", 0) != n):
                raise ValueError("Invalid ordered dispatch")
            if r["calls"].get("hit", 0) < n * 2 or r["calls"].get("tree", 0) < n * 2:
                raise ValueError("Missing native probes")
            if any(len(pair) != 2 or any(type(v) is not int or not 0 <= v < 320 for v in pair)
                   for pair in r["points"]):
                raise ValueError("Invalid coordinates")
            positive = n == 2 and r["done"] and r["raw_reward"] == 1
            if r["success"] is not positive:
                raise ValueError("Reward mismatch")
            stats["success"] += positive
            stats["reported_success"] += r["status"] == "SUCCESS"
            stats["false_success"] += not positive and r["status"] == "SUCCESS"
            stats[str(n) + "_clicks"] += 1
            stats["negative_reward"] += r["done"] and r["raw_reward"] == -1
        result[name] = {"sha256": digest(path), **stats}
    matched = Counter()
    for i in sorted(expected):
        a, b = arms["strict"][i], arms["context"][i]
        if all(a[k] and a[k] == b[k] for k in ("frame_sha256", "instruction_sha256")):
            matched[("hit" if a["success"] else "fail") + "->" + ("hit" if b["success"] else "fail")] += 1
    result["same_input"] = sum(matched.values())
    result["paired"] = matched
    return result


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("data", type=Path)
    p.add_argument("predictions", type=Path)
    p.add_argument("--refined", action="store_true")
    p.add_argument("--categories", action="store_true", help="Stratify visible tasks by overlapping official labels")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--browser", action="store_true", help="Treat arguments as strict and context MiniWoB logs")
    mode.add_argument("--sequence", action="store_true", help="Score two-click MiniWoB agent episodes")
    p.add_argument("--start", type=int)
    p.add_argument("--trials", type=int, default=20)
    args = p.parse_args()
    if args.browser or args.sequence:
        if args.refined or args.categories or not 1 <= args.trials <= 1000:
            p.error("Expected 1 to 1000 trials and no --refined for MiniWoB")
        scorer = browser_score if args.browser else sequence_score
        start = args.start if args.start is not None else (160 if args.browser else 200)
        print(json.dumps(scorer(args.data, args.predictions, start, args.trials), indent=2))
        raise SystemExit
    selection = "OSWorld-G_refined.json" if args.refined else "OSWorld-G.json"
    print(json.dumps(score(args.data, args.predictions, selection, args.categories), indent=2))

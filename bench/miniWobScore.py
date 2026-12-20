"""Recompute paired MiniWoB++ outcomes. The official reward is the only positive signal."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys

TASKS = ("click-button", "click-link", "click-tab", "click-dialog", "click-color", "click-shape")


def read(path):
    payload = Path(path).read_bytes()
    by_key = {}
    for line in payload.splitlines():
        r = json.loads(line)
        key = r["task"], r["seed"]
        if key in by_key or key[0] not in TASKS or type(key[1]) is not int:
            raise ValueError("Invalid or duplicate trial")
        if type(r["done"]) is not bool or type(r["click"]) is not bool:
            raise ValueError("Missing termination or dispatch flag")
        success = r["click"] and r["done"] and r["raw_reward"] == 1
        if r["success"] is not success:
            raise ValueError("Inconsistent reward")
        if r["click"] and (r.get("withheld") or r.get("fault")):
            raise ValueError("Click recorded after abstention")
        by_key[key] = r
    return by_key, sha256(payload).hexdigest()


def compare(left, right, start=60, trials=20):
    a, ah = read(left)
    b, bh = read(right)
    expected = {(task, seed) for task in TASKS for seed in range(start, start + trials)}
    if a.keys() != expected or b.keys() != expected:
        raise ValueError("Incomplete comparison")
    groups = {}
    for task in (*TASKS, "overall"):
        selected = [key for key in sorted(expected) if task == "overall" or key[0] == task]
        common = [k for k in selected if a[k]["frame_sha256"] and a[k]["instruction_sha256"]
                  and all(a[k][field] == b[k][field] for field in ("frame_sha256", "instruction_sha256"))]
        group = {"total": len(selected), "same_input": len(common),
                 "matched_unique_inputs": len({(a[k]["frame_sha256"], a[k]["instruction_sha256"]) for k in common})}
        for arm, observations in (("ocr", a), ("vision", b)):
            cases = [observations[k] for k in selected]
            group[arm] = {
                "success": sum(r["success"] for r in cases),
                "clicked_without_success": sum(r["click"] and not r["success"] for r in cases),
                "abstention": Counter(r.get("withheld") or r.get("fault") or "missing" for r in cases if not r["click"]),
                "same_input_success": sum(observations[k]["success"] for k in common),
            }
        group["same_input_paired"] = Counter(
            ("hit" if a[k]["success"] else "fail") + "->" + ("hit" if b[k]["success"] else "fail") for k in common)
        groups[task] = group
    return {"seeds": [start, start + trials - 1], "ocr_sha256": ah, "vision_sha256": bh, "groups": groups}


def score_pilot(files, start):
    """Validate paired inputs, actual dispatches and rewards, including failed episodes."""
    report = {"scope": "Headless Edge, public MiniWoB++ click-button, UIA-compatible browser adapter, "
                       "autonomous_run, quoted button name. Negative cases test absence, ignoring the original page reward.",
              "seeds": [start, start + 19]}
    reference = None
    expected = {(i, k) for i in range(start, start + 20) for k in ("present", "missing")}
    for path in files:
        data = Path(path).read_bytes()
        arm = Path(path).stem.split("-")[-1]
        if not arm or arm in report:
            raise ValueError("Expected distinct arm names at the end of the file names")
        rows = [json.loads(line) for line in data.splitlines()]
        by_key = {(r["seed"], r["kind"]): r for r in rows}
        if len(rows) != len(expected) or by_key.keys() != expected:
            raise ValueError("Missing or duplicated pilot trial")
        if reference is None:
            reference = by_key
        same = sum(all(row[k] == reference[key][k] for k in ("frame_sha256", "instruction_sha256", "donor"))
                   for key, row in by_key.items())
        totals = report[arm] = {"sha256": sha256(data).hexdigest(), "same_input": same}
        for (seed, kind), row in by_key.items():
            if (row["frame_sha256"] != by_key[seed, "present"]["frame_sha256"] or
                    row["instruction_sha256"] != by_key[row["donor"], "present"]["instruction_sha256"] or
                    (row["donor"] == seed) != (kind == "present")):
                raise ValueError("Mismatched counterfactual")
            click = row["point"] is not None
            calls = row["calls"]
            if click and (calls.get("hit", 0) < 2 or calls.get("tree", 0) < 2 or
                          len(row["point"]) != 2 or not all(type(v) is int and 0 <= v < 320 for v in row["point"])):
                raise ValueError("Missing control checks or invalid point")
            success = kind == "present" and click and row["done"] is True and row["raw_reward"] == 1
            false_click = kind == "missing" and click
            if (calls.get("click", 0) != int(click) or row["success"] is not success
                    or row["false_click"] is not false_click):
                raise ValueError("Inconsistent dispatch or reward")
            bucket = totals.setdefault(kind, Counter())
            bucket["trials"] += 1
            bucket["clicks"] += click
            bucket["rewarded_present"] += success
            bucket["false_clicks"] += false_click
            bucket["reported_success"] += row["status"] == "SUCCESS"
    return report


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "--pilot":
        print(json.dumps(score_pilot(sys.argv[3:], int(sys.argv[2])), indent=2))
    elif len(sys.argv) == 3:
        print(json.dumps(compare(*sys.argv[1:]), indent=2))
    else:
        sys.exit("Expected two browser logs or --pilot START PILOT_LOG ...")

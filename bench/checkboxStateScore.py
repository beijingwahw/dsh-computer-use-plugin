"""Verify checkbox state experiments and paired interventions, offline."""
from collections import Counter
from hashlib import sha256
import json
from math import isclose
from pathlib import Path
from statistics import median
import sys

from nativeControlScore import audit, identity, index, rows


def validate(r, state_goals, preset, granted):
    actions = audit(r, True)
    if (r["task"] != "click-checkboxes-large" or r["state_goals"] is not state_goals
            or r["fixture_submit"] is not granted or r["preset"] is not preset):
        raise ValueError("Wrong task, intervention, or permission")
    for key in ("fields", "requested", "selected", "matches", "initial", "initial_matches",
                "minimal_toggles", "elapsed_ms", "seed"):
        if type(r[key]) is not int or r[key] < 0:
            raise ValueError("Invalid integer " + key)
    n, k, initial, overlap = r["fields"], r["requested"], r["initial"], r["initial_matches"]
    expected_initial = sum((i + r["seed"]) % 2 == 0 for i in range(n)) if preset else 0
    if (not 5 <= k <= n <= 12 or n < 7 or initial != expected_initial or
            not max(0, k + initial - n) <= overlap <= min(initial, k)):
        raise ValueError("Impossible initial configuration")
    optimal = initial + k - 2*overlap
    if optimal != r["minimal_toggles"]:
        raise ValueError("Incorrect symmetric difference")
    selected, matches = r["selected"], r["matches"]
    if selected > n or not max(0, k + selected - n) <= matches <= min(k, selected):
        raise ValueError("Impossible final selection")
    errors = selected + k - 2*matches
    submitted = r["done"] and isclose(r["raw_reward"], 1 - 2*errors/n, abs_tol=1e-9)
    if (not r["done"] and r["raw_reward"] != 0) or (r["done"] and not submitted and r["raw_reward"] != -1):
        raise ValueError("Inconsistent terminal score")
    if not granted and (r["done"] or r["status"] == "SUCCESS" or actions > optimal):
        raise ValueError("Unapproved submit")
    if actions > (n if state_goals else k) + 1:
        raise ValueError("Too many pointer events")
    full = granted and submitted and errors == 0 and r["raw_reward"] == 1
    if r["success"] is not full or (full and actions != optimal + 1):
        raise ValueError("Full reward must correspond to exact minimal selection and one submit")
    if state_goals and (full or r["status"] == "ACTION_REQUIRED"):
        calls = r["calls"]
        # A change takes at least 5 reads. An already correct value takes 4.
        # One extra tree enumerates labels. Submit gets 3 reads or 2 pending approval.
        if (actions != optimal + int(granted) or errors or
                calls["tree"] < 1 + 4*n + optimal + 2 + int(granted) or
                calls["hit"] < n + optimal*2 + 2*int(granted)):
            raise ValueError("State readback or live probes missing")
    return Counter(trials=1, full_reward=int(full), tool_success=int(r["status"] == "SUCCESS"),
                   tool_success_without_full_reward=int(r["status"] == "SUCCESS" and not full),
                   held_for_approval=int(not granted and errors == 0 and r["status"] == "ACTION_REQUIRED"),
                   controls=n, required_on=k-overlap, required_off=initial-overlap,
                   already_correct=n-optimal, actual_clicks=actions, final_errors=errors)


def score(folder, start=380, count=20, hold=6):
    report = {}
    groups = {}
    for arm, arguments in (("baseline", (False, True, True)), ("mixed", (True, True, True)),
                           ("clean", (True, False, True)), ("hold", (True, True, False))):
        path = folder / (arm + ".jsonl")
        data = groups[arm] = index(rows(path), start, hold if arm == "hold" else count)
        totals = Counter()
        for record in data.values():
            totals.update(validate(record, *arguments))
        report[arm] = {**totals, "sha256": sha256(path.read_bytes()).hexdigest(),
                       "median_ms": median(r["elapsed_ms"] for r in data.values())}
    for seed, item in groups["mixed"].items():
        for arm in ("baseline", "clean", "hold"):
            if seed not in groups[arm]:
                continue
            other = groups[arm][seed]
            if (identity(item)[1] != identity(other)[1] or item["fields"] != other["fields"]
                    or item["requested"] != other["requested"]):
                raise ValueError("Instruction mismatch")
            if arm == "clean":
                if identity(item)[0] == identity(other)[0]:
                    raise ValueError("No change in preset pixels")
                continue
            if identity(item) != identity(other) or item["initial_matches"] != other["initial_matches"]:
                raise ValueError("Preset mismatch")
            if arm == "hold" and (not item["success"] or other["points"] != item["points"][:-1]):
                raise ValueError("Approval control does not match pre-submit events")
    return report


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), indent=2))

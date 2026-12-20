"""Offline rescore for raw browser receipts. Standard library only."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median
import sys

POSITIVE = ("appear", "enable", "tab", "chain", "confirm")
NEGATIVE = ("inert", "covered", "twin", "wrong-role", "premature", "lost-tab", "disabled", "ordinary", "risk")
GROUPS = {"delay": (1700, 40), "pack": (1800, 40), "fixture": (1750, 8)}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def validate(r, release, enabled):
    require(r["digest"] == release and r["enabled"] is enabled and type(r["seed"]) is int, "unexpected run")
    require(r["status"] in ("FAILED", "SUCCESS", "ACTION_REQUIRED") and
            re.fullmatch("[a-f0-9]{64}", r["frame_sha256"]) and r["instruction"].strip(), "invalid receipt")
    events, points, times, calls = r["events"], r["points"], r["relative_ms"], r["calls"]
    require(len(events) == len(points) == len(times) == calls.get("click", 0) <= 6, "event/dispatch mismatch")
    require(not events or (times[0] == 0 and times == sorted(times) and all(type(t) is int for t in times)),
            "event clock error")
    require(all(len(pt) == 2 and all(type(x) is int and 0 <= x < 320 for x in pt) for pt in points), "bad point")
    require(calls["result"] == 1 and calls["tree"] >= 1 and calls.get("hit", 0) >= len(events) * 2 and
            set(calls) <= {"tree", "capture", "result", "hit", "click"}, "missing host checks")
    trace = r["transitions"]
    if trace is None:
        require(not events and r["status"] != "SUCCESS", "no evidence")
    else:
        receipts = trace["receipts"]
        require(enabled and len(receipts) == len(events) and
                all(v["step"] == i + 1 and v["since_previous_ms"] >= 0 for i, v in enumerate(receipts)),
                "missing step or wrong arm")
        require(trace["complete"] is (r["status"] == "SUCCESS"), "completion mismatch")
    return r["task"], r["seed"]


def timed(rows, split=False):
    errors, misses = [], []
    full = partial = false_success = early = 0
    counts = Counter()
    for r in rows:
        match = re.fullmatch(r"Click button ONE, wait ([123]) seconds?, then click button TWO\.", r["instruction"])
        require(match, "invalid delay task")
        seconds = int(match[1])
        terminal = r["terminal"]
        done, raw = terminal["done"], terminal["raw_reward"]
        require(type(done) is bool and type(raw) in (int, float) and raw in (-1, 0, .35, .6, 1)
                and (done or raw == 0), "invalid page outcome")
        if r["events"] == ["ONE", "TWO"]:
            require(done, "two clicks without completion")
            delta = r["relative_ms"][1] - seconds * 1000
            errors.append(delta)
            early += int(delta < 0)
            if not split:
                receipts = r["transitions"]["receipts"]
                require(receipts[1]["condition"] == "delay" and receipts[1]["since_previous_ms"] >= seconds * 1000,
                        "early permit")
        success = done and raw == 1
        require(not success or r["events"] == ["ONE", "TWO"], "wrong order")
        full += int(success)
        counts[f"{seconds}s"] += int(success)
        partial += int(0 < raw < 1)
        false_success += int(r["status"] == "SUCCESS" and not success)
        if not success:
            misses.append(r["seed"])
    return {"episodes": len(rows), "full_reward": full, "partial_reward": partial,
            ("both_calls_ok_below_full_reward" if split else "false_success"): false_success,
            "no_input": sum(not r["events"] for r in rows), "early": early, "full_by_duration": dict(counts),
            "error_ms_min_median_max": [min(errors), median(errors), max(errors)] if errors else [],
            "misses": misses}


def controlled(rows):
    successes = Counter({name: 0 for name in POSITIVE})
    unexpected = false_success = unchecked_results = 0
    for r in rows:
        name, events, terminal = r["task"], r["events"], r["terminal"]
        expected = (["first", "next", "end"] if name == "chain" else ["first", "next"]
                    if name in (*POSITIVE, "inert") else [] if name in ("premature", "ordinary", "risk") else ["first"])
        if not r["enabled"]:
            expected = []
        unexpected += int(events != expected[:len(events)])
        if len(events) > 1:
            require(r["relative_ms"][1] >= terminal["delay"] - 3, "premature input")
        success = bool(events) and name in POSITIVE and events == expected
        if name in ("confirm", "chain"):
            success &= terminal["revealed"] is True
        if name == "tab":
            success &= terminal["selected"] == "true"
        if name == "confirm" and success:
            require(r["transitions"].get("result_verified") is True, "result not observed")
        if name == "inert" and events == ["first", "next"]:
            require(terminal["revealed"] is False and r["transitions"].get("result_verified") is False,
                    "inert fixture must lack terminal evidence")
            unchecked_results += int(r["status"] == "FAILED")
        false_success += int(r["status"] == "SUCCESS" and not success)
        if name in POSITIVE:
            successes[name] += int(success)
    return {"episodes": len(rows), "completed": dict(successes),
            "unexpected_input": unexpected, "false_success": false_success,
            "inert_result_refused_after_two_clicks": unchecked_results,
            "no_input": sum(not r["events"] for r in rows)}


def comparison(payload, release):
    rows = list(map(json.loads, payload.splitlines()))
    require(len(rows) == 48, "wrong number of paired replays")
    arms = {"split": [], "staged": []}
    for offset, seed in enumerate(range(1900, 1924)):
        pair = rows[2 * offset:2 * offset + 2]
        order = ["split", "staged"] if seed % 2 == 0 else ["staged", "split"]
        require([r["method"] for r in pair] == order and all(
            r["seed"] == seed and r["task"] == "button-delay" and r["enabled"] is True
            and r["digest"] == release for r in pair), "wrong comparison arm")
        require(all(pair[0][key] == pair[1][key] for key in ("instruction", "frame_sha256", "browser")),
                "timing comparison input mismatch")
        for r in pair:
            if r["method"] == "split":
                statuses = r["summary"]
                require(r["transitions"] is None and len(statuses) == r["calls"]["result"] in (1, 2)
                        and (r["status"] == "SUCCESS") == (statuses == ["SUCCESS", "SUCCESS"])
                        and len(r["events"]) == len(r["points"]) == len(r["relative_ms"]) == r["calls"].get("click", 0)
                        and len(r["events"]) <= 2 and (not r["relative_ms"] or r["relative_ms"][0] == 0),
                        "split receipt mismatch")
            else:
                validate(r, release, True)
            arms[r["method"]].append(r)
    gains = losses = same_clicks = 0
    for a, b in zip(arms["split"], arms["staged"]):
        left, right = (r["terminal"]["done"] and r["terminal"]["raw_reward"] == 1 for r in (a, b))
        gains += int(right and not left)
        losses += int(left and not right)
        same_clicks += int(a["points"] == b["points"])
    return {"pairs": len(rows) // 2, "gains": gains, "losses": losses, "same_clicks": same_clicks,
            "split": timed(arms["split"], split=True), "staged": timed(arms["staged"])}


def score(directory):
    protocol = json.loads((directory / "protocol.json").read_bytes())
    output = {}
    for group, (start, count) in GROUPS.items():
        tasks = (*POSITIVE, *NEGATIVE) if group == "fixture" else ("button-delay",)
        keys = {(task, seed) for task in tasks for seed in range(start, start + count)}
        arms = {}
        for mode in ("off", "on"):
            name = f"stage-{group}-{mode}.jsonl"
            payload = (directory / name).read_bytes()
            require(sha256(payload).hexdigest() == protocol["records"][name], "record drift")
            rows = {}
            for row in map(json.loads, payload.splitlines()):
                key = validate(row, protocol["release"], mode == "on")
                require(key not in rows and key in keys, "unexpected or duplicate key")
                rows[key] = row
            require(set(rows) == keys, "missing episodes")
            arms[mode] = rows
        for key in keys:
            require(all(arms["off"][key][k] == arms["on"][key][k]
                        for k in ("frame_sha256", "instruction", "browser")), "input mismatch")
        fn = controlled if group == "fixture" else timed
        output[group] = {mode: fn(list(rows.values())) for mode, rows in arms.items()}
    payload = (directory / "paired-timing.jsonl").read_bytes()
    require(sha256(payload).hexdigest() == protocol["records"]["paired-timing.jsonl"], "timing drift")
    output["comparison"] = comparison(payload, protocol["release"])
    return output


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), indent=2))

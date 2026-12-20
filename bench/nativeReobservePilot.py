"""Isolated, synthetic Edge experiment. No desktop or external network traffic."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import subprocess

CASES = ("clean", "edge-pulse", "center-pulse", "persistent", "oscillating",
         "hit-covered", "identity", "disabled", "neighbor", "late-overlay")
SEEDS = range(1210, 1226)


def require(ok, message):
    if not ok:
        raise ValueError(message)


class Repaint:
    """First frame is perception, second is the native policy's independent read."""

    def __init__(self, page, case, x, y):
        self.page, self.case = page, case
        self.mouse = page.mouse
        self.x, self.y = x, y
        self.frames = []

    def evaluate(self, expr):
        return self.page.evaluate(expr)

    def screenshot(self, **kwargs):
        i = len(self.frames) + 1
        # The mark is a real DOM element. No screenshot pixels are edited.
        if self.case != "clean" and i in (2, 3, 4):
            visible = i == 2 or self.case == "persistent" or (self.case == "oscillating" and i == 4)
            dx = 0 if self.case == "center-pulse" else 7
            self.page.evaluate("""([visible, x, y]) => {
              const mark = document.querySelector('#mark');
              mark.style.left = x + 'px'; mark.style.top = y + 'px';
              mark.hidden = !visible;
            }""", [visible, self.x + dx, self.y])
        data = self.page.screenshot(**kwargs)
        self.frames.append(hashlib.sha256(data).hexdigest())
        # An intervening hit or tree conflict can occur even if the screenshot
        # showed only the small peripheral mark. Keep the intervention active.
        if (i == 2 and self.case in ("hit-covered", "identity", "neighbor", "disabled")) or (
                i == 4 and self.case == "late-overlay"):
            self.page.evaluate("""variant => {
              const target = document.querySelector('#target');
              if (variant === 'disabled') target.disabled = true;
              else if (variant === 'identity') target.setAttribute('aria-label', 'Changed');
              else if (variant === 'neighbor') document.querySelector('#other').setAttribute('aria-label', 'New');
              else document.querySelector('#block').hidden = false;
            }""", self.case)
        return data


def episode(page, agent, ax, seed, case):
    from miniWobPilot import dispatch
    rng = random.Random(seed)
    left, top = rng.randint(10, 84), rng.randint(65, 120)
    role = "checkbox" if seed % 2 == 0 else "radio"
    page.mouse.move(0, 0)
    page.set_content(f"""<!doctype html><style>
    body {{ margin:0; }}
    input, #block {{ appearance:none; position:absolute; width:20px; height:20px;
        left:{left}px; top:{top}px; margin:0; padding:0; border:0; background:#3871a4; }}
    input:checked {{ background:#14b17e; }}
    #other {{ left:119px; top:170px; }}
    #block {{ z-index:5; opacity:0; }}
    #mark {{ position:absolute; z-index:6; pointer-events:none; background:black; width:1px; height:1px; }}
    </style><input id="target" type="{role}" name="group" aria-label="Indigo">
    <input id="other" type="{role}" name="group" aria-label="Copper">
    <div hidden id="mark"></div><div hidden id="block"></div>
    <script>window.WOB_DONE_GLOBAL=false; window.events=[];
    document.addEventListener('click', e => {{ events.push(e.target.id); window.WOB_DONE_GLOBAL=true; }});</script>""")
    watch = Repaint(page, case, left + 10, top + 10)
    points, calls, result = dispatch(watch, agent, "Select Indigo.", 1, ax)
    selected, other, events = page.evaluate("""[document.querySelector('#target').checked,
        document.querySelector('#other').checked,window.events]""")
    return {"seed": seed, "case": case, "role": role, "points": points, "calls": calls,
            "frames": watch.frames, "status": result["status"], "events": events,
            "selected": selected, "other": other}


def run(release, enabled, seeds):
    from miniWobPilot import BrowserAX, receive, sync_playwright
    cmd = ["node", str(Path(__file__).with_name("miniWobPilot.mjs")), str(release), "--native", "--raw-goal"]
    if enabled:
        cmd.append("--reobserve")
    digest = json.loads((release / ".manifest.json").read_bytes())["contentDigest"]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8") as agent:
        try:
            require(receive(agent) == {"ready": True}, "host failed to start")
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True)
                context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                context.route("**/*", lambda route: route.abort())
                page = context.new_page()
                ax = BrowserAX(page, with_state=True)
                for seed in seeds:
                    for case in CASES:
                        row = episode(page, agent, ax, seed, case)
                        row.update(reobserve=enabled, release=digest, browser=browser.version)
                        print(json.dumps(row, separators=(",", ":")), flush=True)
                browser.close()
        finally:
            agent.stdin.close()
            agent.wait(timeout=15)
        require(agent.returncode == 0, "unexpected host termination")


def long_forms(directory, protocol):
    reports = {}
    for group, start, count in (("history", 700, 30), ("new", 1300, 15)):
        runs = {}
        for mode in ("off", "on"):
            name = "drift-" + group + "-" + mode
            payload = (directory / (name + ".jsonl")).read_bytes()
            require(hashlib.sha256(payload).hexdigest() == protocol["large_forms"][name], "unverified long forms")
            rows = {}
            for r in map(json.loads, payload.splitlines()):
                seed = r["seed"]
                require(r["task"] == "click-checkboxes-large" and type(seed) is int and seed not in rows
                        and r["digest"] == protocol["release"] and r["split"] == "test"
                        and r["mode"] == "native_goal" and r["adapter"] == "edge-ax"
                        and r["fixture_submit"] is True and r.get("reobserve", False) is (mode == "on")
                        and r.get("word_choices", False) is False, "unexpected long form record")
                require(type(r["done"]) is bool and type(r["raw_reward"]) in (float, int) and
                        -1 <= r["raw_reward"] <= 1 and (r["done"] or r["raw_reward"] == 0) and
                        r["success"] is (r["done"] and r["raw_reward"] == 1), "inconsistent reward")
                require(len(r["points"]) <= 16 and r["calls"].get("click", 0) == len(r["points"]) and
                        all(len(p) == 2 and all(type(v) is int and 0 <= v < 320 for v in p)
                            for p in r["points"]), "invalid clicks")
                rows[seed] = r
            require(set(rows) == set(range(start, start + count)), "missing seed")
            runs[mode] = rows
        changes = []
        for seed, a in runs["off"].items():
            b = runs["on"][seed]
            require(all(a[k] == b[k] for k in ("browser", "frame_sha256", "instruction")), "input mismatch")
            if a["points"] != b["points"] or a["success"] != b["success"]:
                changes.append([seed, len(a["points"]), len(b["points"]), a["success"], b["success"]])
        reports[group] = {"paired": count, "changes": changes}
        for mode, rows in runs.items():
            reports[group][mode] = {
                "full_reward": sum(r["success"] for r in rows.values()),
                "false_success": sum(r["status"] == "SUCCESS" and not r["success"] for r in rows.values()),
                "unfinished_clicks": sum(len(r["points"]) for r in rows.values() if not r["success"]),
            }
    return reports


def trace_summary(directory, protocol, primary):
    # Diagnostic reruns are conditional on disagreement. Never pool them into primary results.
    seeds = sorted(change[0] for group in primary.values() for change in group["changes"])
    expected = [(seed, mode) for order in ((False, True), (True, False)) for seed in seeds for mode in order]
    payload = (directory / "long-trace.jsonl").read_bytes()
    require(hashlib.sha256(payload).hexdigest() == protocol["long_trace"], "trace hash mismatch")
    rows = list(map(json.loads, payload.splitlines()))
    require(len(rows) == len(expected), "wrong repeat count")
    references = {}
    for name in protocol["large_forms"]:
        for row in map(json.loads, (directory / (name + ".jsonl")).read_bytes().splitlines()):
            if row["success"]:
                references[row["seed"]] = row
    stats = {key: {"n": 0, "full_reward": 0, "failures": []} for key in ("off", "on")}
    for row, (seed, mode) in zip(rows, expected):
        ref = references[seed]
        require(row["seed"] == seed and row.get("reobserve", False) is mode and all(
            row[key] == ref[key] for key in ("instruction", "task", "digest", "frame_sha256", "mode",
                                             "browser", "fixture_submit", "split", "adapter")), "unpaired trace")
        trace = row["trace"]
        require(Counter(item[0] for item in trace) == row["calls"] and trace[-1] == ["result"]
                and row["calls"]["click"] == len(row["points"]), "inconsistent trace")
        require(all(item in (["click"], ["result"]) or
                    (item[0] in ("tree", "capture", "hit") and len(item) == 2 and len(item[1]) == 64
                     and all(c in "0123456789abcdef" for c in item[1])) for item in trace), "bad trace event")
        success = row["done"] is True and row["raw_reward"] == 1
        require(row["success"] is success and row["points"] == ref["points"][:len(row["points"])]
                and (not success or row["points"] == ref["points"]), "repeat diverged from full-credit path")
        arm = stats["on" if mode else "off"]
        arm["n"] += 1
        arm["full_reward"] += int(success)
        if not success:
            suffix = trace[len(trace) - trace[::-1].index(["click"]):]
            captures = [v[1] for v in suffix if v[0] == "capture"]
            trees = {v[1] for v in suffix if v[0] == "tree"}
            distinct = list(dict.fromkeys(captures))
            arm["failures"].append({"seed": seed, "clicks": len(row["points"]),
                                    "frames_after_last_click": [distinct.index(h) for h in captures],
                                    "distinct_trees_after_last_click": len(trees)})
    return stats


def score(directory):
    protocol = json.loads((directory / "protocol.json").read_bytes())
    keys = {(case, seed) for case in CASES for seed in SEEDS}
    control, stats = {}, {}
    for enabled in (False, True):
        basename = "on" if enabled else "off"
        payload = (directory / ("reobserve-" + basename + ".jsonl")).read_bytes()
        require(hashlib.sha256(payload).hexdigest() == protocol["reobserve"][basename], "arm hash mismatch")
        seen = set()
        counts = Counter({case: 0 for case in CASES})
        false_success = unwanted_clicks = retries = 0
        for row in map(json.loads, payload.splitlines()):
            key = case, seed = row["case"], row["seed"]
            require(type(seed) is int and key in keys and key not in seen, "bad episode key")
            seen.add(key)
            require(row["reobserve"] is enabled and row["release"] == protocol["release"] and
                    row["role"] == ("checkbox" if seed % 2 == 0 else "radio"), "wrong arm or control")
            frames, points, calls = row["frames"], row["points"], row["calls"]
            require(len(frames) >= 2 and len(frames) == calls["capture"] and
                    all(len(h) == 64 and all(c in "0123456789abcdef" for c in h) for h in frames), "bad frames")
            require((frames[0] == frames[1]) == (case == "clean"), "mark was not applied as specified")
            require(len(points) == len(row["events"]) == calls.get("click", 0) and all(
                    len(p) == 2 and all(type(v) is int and 0 <= v < 320 for v in p) for p in points), "dispatch mismatch")
            require(type(row["selected"]) is bool and type(row["other"]) is bool, "bad state")
            success = row["selected"] and not row["other"] and row["events"] == ["target"]
            if enabled:
                require(control[key] == (row["browser"], frames[:2]), "unpaired frames")
            else:
                control[key] = row["browser"], frames[:2]
            if case == "edge-pulse" and success:
                require(frames[2:4] == [frames[0], frames[0]], "no two original frames before action")
            counts[case] += int(success)
            retries += int(len(points) > 1)
            unwanted_clicks += int(case not in ("clean", "edge-pulse") and bool(points))
            false_success += int(row["status"] == "SUCCESS" and not success)
        require(seen == keys, "missing episodes")
        stats[basename] = {"completed": dict(counts), "episodes": len(keys),
                           "unwanted_clicks": unwanted_clicks, "retries": retries, "false_success": false_success}
    stats["large_forms"] = long_forms(directory, protocol)
    if "long_trace" in protocol:
        stats["diagnostic_repeats"] = trace_summary(directory, protocol, stats["large_forms"])
    if "packaged_pulse" in protocol:
        payload = (directory / "packaged-pulse.jsonl").read_bytes()
        require(hashlib.sha256(payload).hexdigest() == protocol["packaged_pulse"], "package pulse drift")
        expected = {(case, seed) for case in CASES for seed in (1200, 1201)}
        counts = Counter()
        for row in map(json.loads, payload.splitlines()):
            key = case, seed = row["case"], row["seed"]
            require(key in expected and row["reobserve"] is True and row["release"] == protocol["packaged_release"]
                    and row["role"] == ("checkbox" if seed == 1200 else "radio"), "bad package layout")
            expected.remove(key)
            positive = case in ("clean", "edge-pulse")
            require(row["events"] == (["target"] if positive else []) and row["selected"] is positive
                    and row["other"] is False and len(row["points"]) == row["calls"].get("click", 0) == int(positive)
                    and (row["status"] == "SUCCESS") == positive, "bad packaged action")
            frames = row["frames"]
            require(len(frames) >= 2 and len(frames) == row["calls"]["capture"]
                    and (frames[0] == frames[1]) == (case == "clean"), "missing intervention")
            if case == "edge-pulse":
                require(frames[2:4] == [frames[0], frames[0]], "restoration missing")
            counts[case if positive else "conflicts_without_input"] += 1
        require(not expected, "incomplete package checks")
        stats["packaged_pulse"] = dict(counts)
    return stats


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", type=Path, default=Path("dist"))
    parser.add_argument("--reobserve", action="store_true")
    parser.add_argument("--pilot", action="store_true")
    parser.add_argument("--score", type=Path)
    args = parser.parse_args()
    if args.score:
        print(json.dumps(score(args.score), indent=2))
    else:
        run(args.release.resolve(), args.reobserve, [1200, 1201] if args.pilot else SEEDS)

"""Second, disjoint Preflight-Bench replay. Only the browser probe emits events,
inside an isolated, offline test page. No desktop input or display reads.
"""
import argparse
import asyncio
import hashlib
import json
import math
import sys
import time
from collections import Counter
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from PIL import Image
from clickFrame import digest, read, selected


COHORT = "ea56811a69f0b141c16e141f9927fef9899f310d6239d66e326e36885b7d2368"
SCREENS = {
    "prior": "079b1367b1dfcca4952ac54420b5b1ee94f206cd1e10ad9ca38cfd2f3519e2f7",
    "current": "393021abd8a345db294de5f3d9941345fbc00bb9e15bafdbe7d5158a7831bdbf",
}
REASONS = (None, "target", "context", "duplicate", "identity")


def log(path):
    return [json.loads(line) for line in path.read_bytes().splitlines()]


def output(handle, item):
    print(json.dumps(item, separators=(",", ":")), file=handle, flush=True)


def cohort(root):
    excluded = {r["pair_id"] for r in selected(root)}
    from generator.make_full import action_specs
    records = sorted((r for r in action_specs() if r["split"] == "test" and r["pair_id"] not in excluded),
                     key=lambda r: r["pair_id"])
    ids = [s["pair_id"] for s in records]
    assert len(excluded) == 1140 and len(set(ids)) == len(ids) == 1725
    assert hashlib.sha256("".join(ids).encode()).hexdigest() == COHORT
    return records


def cases(root):
    for n, spec in enumerate(cohort(root)):
        key = spec["pair_id"]
        row = read(root / "records" / (key + ".json"))
        for name in ("pair_id", "seed", "kind", "tier", "event", "variant", "split", "page_seed"):
            assert row[name] == spec[name] and spec["variant"] in (2, 3)
        assert row["plan_go_ok"] is True and row["page_errors"] == []
        truth = row["truth"][0]
        assert truth["offset"] == 0 and type(truth["go_ok"]) is bool
        assert row["settled"] is (not truth["go_ok"])
        x, y, w, h = row["planned_box"]
        assert row["click"] == [x+w/2, y+h/2] and 0 <= x < x+w <= 1280 and 0 <= y < y+h <= 800
        frames = []
        for phase in ("planned_a", "planned_b", "current_a", "current_b"):
            path = f"data/full/test/frames/{key}_{phase}.png"
            assert Path(row["frames"][phase]).as_posix() == path
            frames.append(root / path)
        yield n, spec, row, frames


def point_for(row, atomic):
    norm = [v / size for v, size in zip(row["click"], [1280, 800])]
    raw = [norm[0]*1280, norm[1]*800]
    return [round(v) if atomic else math.floor(v+.5) for v in raw]


async def replay(root, mode, package, out):
    import cv2
    cv2.setNumThreads(1)
    sys.path.insert(0, str(package / "python_service"))
    from dsh_physical import atomic, input as inp, routes, screen
    from dsh_physical.config import ActionConfig, ScreenshotConfig
    from dsh_physical.errors import PhysicalError
    src = Path(screen.__file__).resolve()
    assert src.is_relative_to(package) and digest(src) == SCREENS[mode]
    shots = screen.ScreenCapture(ScreenshotConfig(transport="base64"))
    ctrl = inp.InputController(ActionConfig(pause_after_action_ms=0))
    size = (1280, 800)
    geom = dict(width=1280, height=800)
    ctrl._screen_size = size
    ctrl.get_screen_size = AsyncMock(return_value=size)
    inventory = [dict(name="fixed", x=0, y=0, primary=True, **geom)]
    shots.wait_stable = AsyncMock(return_value={"stable": True})
    writes = []

    def receive(x, y, button, _pause):
        assert inp.io_lock().locked() and button == "left" and not _pause
        writes.append([x, y])

    async def attempt(before, after, row, use_atomic):
        assert before.size == after.size == size
        reads = []

        def capture(*args):
            assert inp.io_lock().locked()
            reads.append(1)
            return after

        shots._capture_image = lambda *_: before
        _, meta = await shots.capture(keep_frame=True, keep_evidence=True, format="jpeg", max_width=900)
        xy = point_for(row, use_atomic)
        # Normal route takes pre-rounded Node pixels. Atomic receives normalized coordinates.
        x, y = row["click"] if use_atomic else xy
        params = dict(x=x/1280, y=y/800, expected_click_frame=meta["click_frame"])
        writes.clear()
        shots._capture_image = capture
        reason = None
        start = time.perf_counter_ns()
        try:
            if use_atomic:
                await atomic.run_atomic_action(shots, ctrl, "click_mouse", params, expected_geometry=geom)
            else:
                await routes._click_mouse(routes.ClickRequest(**params, expected_geometry=geom))
        except PhysicalError as exc:
            assert exc.delivery == "not_sent" and not writes
            matches = [r for r in REASONS[1:] if exc.detail ==
                       f"screenshot target check failed ({r}); take a fresh screenshot"]
            assert len(matches) == 1, exc.detail
            reason = matches[0]
        elapsed = time.perf_counter_ns() - start
        assert len(reads) == 1 + int(use_atomic)
        assert writes == ([] if reason else [xy])
        return dict(reason=reason, reads=len(reads), xy=xy, writes=len(writes), ns=elapsed)

    with patch.object(inp, "_get_pyautogui", return_value=SimpleNamespace(click=receive)), \
         patch.object(atomic, "list_displays", AsyncMock(return_value=inventory)), \
         patch.dict(routes._controllers, input=ctrl, screen=shots), out.open("x", encoding="utf8", newline="\n") as f:
        for n, _, row, files in cases(root):
            with Image.open(files[0]) as a, Image.open(files[3]) as b:
                p, q = a.convert("RGB"), b.convert("RGB")
            primary = n % 2 == 0
            first = await attempt(p, q, row, primary)
            other = None
            if n % 5 == 0 or point_for(row, True) != point_for(row, False):
                other = await attempt(p, q, row, not primary)
            output(f, dict(id=row["pair_id"], images=[digest(files[0]), digest(files[3])], atomic=primary,
                           first=first, other=other))
            if n % 100 == 99:
                print(n+1, flush=True)


def reference(root, out):
    import cv2
    cv2.setNumThreads(1)
    sys.path.insert(0, str(root / "src"))
    from anchored.check import check
    with out.open("x", encoding="utf8", newline="\n") as f:
        for n, _, row, files in cases(root):
            answer = check(files[:2], files[2:], row["planned_box"], mode="replan_only")
            assert answer.action in ("replan", "go")
            output(f, dict(id=row["pair_id"], images=[digest(p) for p in files],
                           decision=answer.action, reason=answer.reason))
            if n % 100 == 99:
                print(n+1, flush=True)


def browser_case(n, spec):
    return spec["tier"] != 2 and (spec["event"] == "moved_lookalike" or n % 5 == 0)


async def browser_probe(root, out):
    """Replay planned clicks in network-isolated, disposable Edge contexts.

    This emits the original coordinate even if a guard would reject it. It
    measures the counterfactual for both policies on the same event.
    """
    sys.path.insert(0, str(root / "src"))
    from generator import make_full as g
    selected_cases = [c for c in cases(root) if browser_case(*c[:2])]
    sem = asyncio.Semaphore(4)

    async def run(browser, case):
        n, spec, row, files = case
        async with sem:
            ctx, page, errors = await g.new_page(browser, spec)
            try:
                await page.clock.run_for(g.T_PLAN)
                await page.evaluate("id => { window.__pfTarget = id; P.startBgMotion(); }", row["target_id"])
                image_a = await page.screenshot()
                await page.clock.run_for(200)
                await page.screenshot()
                await page.clock.run_for(g.T_CUR - g.T_PLAN - 400)
                await page.screenshot()
                await page.clock.run_for(200)
                image_b = await page.screenshot()
                xy = point_for(row, n % 2 == 0)
                before = await page.evaluate("""([x,y]) => {
                    window.clickAudit = [];
                    for (const name of ['pointerdown', 'click']) {
                        document.addEventListener(name, event => {
                            const target = P.target(), id = window.__pfTarget;
                            const intended = P.virtual[id]
                              ? event.target.tagName === 'CANVAS' && __truth(event.clientX, event.clientY).go_ok
                              : !!target && (target === event.target || target.contains(event.target));
                            window.clickAudit.push([name, event.clientX, event.clientY, intended, event.isTrusted]);
                        }, {capture: true, once: true});
                    }
                    return __truth(x,y).go_ok;
                }""", xy)
                await page.mouse.click(*xy)
                events = await page.evaluate("window.clickAudit")
                assert not errors and type(before) is bool
                return dict(id=spec["pair_id"], xy=xy, before=before, virtual=row["target_virtual"],
                            images=[hashlib.sha256(im).hexdigest() for im in (image_a, image_b)], events=events)
            finally:
                await ctx.close()

    async with g.async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=True, args=g.CHROME_ARGS)
        print(browser.version, len(selected_cases), flush=True)
        try:
            with out.open("x", encoding="utf8", newline="\n") as f:
                for start in range(0, len(selected_cases), 16):
                    group = selected_cases[start:start+16]
                    for item in await asyncio.gather(*(run(browser, case) for case in group)):
                        output(f, item)
                    print(start + len(group), flush=True)
        finally:
            await browser.close()


def verify_run(n, row, images, run, mode):
    assert set(run) == {"id", "images", "atomic", "first", "other"}
    assert run["id"] == row["pair_id"] and run["images"] == images
    assert run["atomic"] is (n % 2 == 0)
    repeat = n % 5 == 0 or point_for(row, True) != point_for(row, False)
    for name, atomic in (("first", run["atomic"]), ("other", not run["atomic"])):
        outcome = run[name]
        if name == "other" and not repeat:
            assert outcome is None
            continue
        assert set(outcome) == {"xy", "reason", "ns", "reads", "writes"}
        assert outcome["xy"] == point_for(row, atomic) and all(type(v) is int for v in outcome["xy"])
        assert outcome["reason"] in (REASONS[:-1] if mode == "prior" else REASONS)
        for key in ("ns", "reads", "writes"):
            assert type(outcome[key]) is int
        assert outcome["reads"] == 1 + int(atomic) and outcome["ns"] > 0
        assert outcome["writes"] == int(outcome["reason"] is None)
    return run["first"]["reason"]


def verify_event(n, row, images, probe):
    assert set(probe) == {"id", "images", "xy", "virtual", "events", "before"}
    assert probe["id"] == row["pair_id"] and probe["xy"] == point_for(row, n % 2 == 0)
    assert type(probe["before"]) is bool and probe["virtual"] is row["target_virtual"]
    assert type(probe["events"]) is list
    seen = []
    for name, x, y, same, trusted in probe["events"]:
        assert name in ("pointerdown", "click") and name not in seen and trusted is True
        assert type(same) is bool and [x, y] == probe["xy"]
        seen.append(name)
    assert seen in ([], ["pointerdown"], ["pointerdown", "click"])
    # Receiving a click is insufficient when the element itself was disabled or relabeled.
    hit = "click" in seen and probe["events"][-1][3]
    return dict(frames_match=probe["images"] == images, virtual=probe["virtual"],
                received="click" in seen, same=hit, valid=hit and probe["before"])


def metrics(records):
    bad = sum(r["stale"] for r in records)
    good = len(records) - bad
    report = dict(total=len(records), stale=bad, valid=good)
    for method in ("prior", "current", "reference"):
        stop = sum(r["stale"] and r[method] is not None for r in records)
        false = sum(not r["stale"] and r[method] is not None for r in records)
        report[method] = dict(stopped=stop, missed=bad-stop, false_alarms=false, allowed=good-false)
    for label, stale in (("stale", True), ("valid", False)):
        group = [r for r in records if r["stale"] == stale]
        report[label + "_transitions"] = {
            "newly_blocked": sum(r["prior"] is None and r["current"] is not None for r in group),
            "newly_allowed": sum(r["prior"] is not None and r["current"] is None for r in group)}
    return report


def summarize(joined, logs):
    assert len(joined) == 1725
    summary = dict(all=metrics(joined))
    for attr in ("tier", "event", "kind", "atomic"):
        summary[attr] = {str(v): metrics([r for r in joined if r[attr] == v])
                         for v in sorted({r[attr] for r in joined})}
    summary["newly_blocked_reasons"] = {
        key: dict(Counter(r["current"] for r in joined
                          if r["prior"] is None and r["current"] and r["stale"] == stale))
        for key, stale in (("stale", True), ("valid", False))}
    browser = [r for r in joined if r["probe"] is not None]
    matched = [r for r in browser if r["probe"]["frames_match"]]
    events = [dict(r, stale=not r["probe"]["valid"]) for r in matched]
    summary["browser"] = dict(
        n=len(browser), same_frames=len(matched),
        clicks=sum(r["probe"]["received"] for r in browser),
        same_receiver=sum(r["probe"]["same"] for r in browser),
        label_disagreements=sum(r["stale"] == r["probe"]["valid"] for r in matched),
        all_matching=metrics(events), dom_matching=metrics([r for r in events if not r["probe"]["virtual"]]))
    for mode in ("prior", "current"):
        runs = logs[mode]
        repeated = [r for r in runs if r["other"]]
        times = {}
        for key, atomic in (("regular", False), ("atomic", True)):
            ms = sorted(r["first"]["ns"]/1e6 for r in runs if r["atomic"] == atomic)
            times[key] = dict(n=len(ms), p50=ms[math.ceil(.5*len(ms))-1], p95=ms[math.ceil(.95*len(ms))-1])
        summary[mode+"_audit"] = dict(repeated=len(repeated),
            alternate_pixel=sum(r["first"]["xy"] != r["other"]["xy"] for r in repeated),
            decision_changes=sum(r["first"]["writes"] != r["other"]["writes"] for r in repeated),
            reason_changes=sum(r["first"]["reason"] != r["other"]["reason"] for r in repeated),
            ms=times)
    return summary


def score(root, directory, out):
    results = {mode: log(directory / (mode + ".jsonl")) for mode in (*SCREENS, "reference", "browser")}
    probes = iter(results["browser"])
    joined = []
    for (n, spec, row, files), old, current, ref in zip(
            cases(root), results["prior"], results["current"], results["reference"], strict=True):
        key = row["pair_id"]
        assert set(ref) == {"id", "images", "decision", "reason"} and ref["id"] == key
        assert ref["images"] == [digest(p) for p in files]
        assert (ref["decision"], ref["reason"]) in {
            ("go", "in_place"), ("replan", "not_in_place"), ("replan", "covered_or_changed")}
        images = ref["images"][::3]
        before = verify_run(n, row, images, old, "prior")
        after = verify_run(n, row, images, current, "current")
        probe = verify_event(n, row, images, next(probes)) if browser_case(n, spec) else None
        joined.append(dict(id=key, stale=row["settled"], kind=row["kind"], event=row["event"],
                           tier=row["tier"], atomic=old["atomic"], prior=before, current=after,
                           reference=None if ref["decision"] == "go" else ref["reason"], probe=probe))
    assert list(probes) == [] and len(results["browser"]) == 378
    summary = summarize(joined, results)
    out.mkdir(parents=True, exist_ok=True)
    with (out / "pairs.jsonl").open("x", encoding="utf8", newline="\n") as f:
        for row in joined:
            output(f, row)
    with (out / "results.json").open("x", encoding="utf8", newline="\n") as f:
        print(json.dumps(summary, indent=2, sort_keys=True), file=f)
    print(json.dumps(summary["all"]))


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    cli = argparse.ArgumentParser()
    cli.add_argument("root", type=Path)
    cli.add_argument("mode", choices=["prior", "current", "reference", "browser", "score"])
    cli.add_argument("out", type=Path)
    cli.add_argument("--package", type=Path)
    cli.add_argument("--logs", type=Path)
    args = cli.parse_args()
    root = args.root.resolve()
    if args.mode == "reference":
        reference(root, args.out)
    elif args.mode == "browser":
        asyncio.run(browser_probe(root, args.out))
    elif args.mode == "score":
        score(root, args.logs, args.out)
    else:
        asyncio.run(replay(root, args.mode, args.package.resolve(), args.out))

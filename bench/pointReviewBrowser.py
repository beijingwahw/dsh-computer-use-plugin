"""MiniWoB++ reward and absence test. Live requests are shared, then replayed in new episodes."""
import argparse
import base64
from collections import Counter
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import subprocess
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from miniWobAbsence import observe


def digest(data):
    return hashlib.sha256(data).hexdigest()


def start(stack, filename, *args):
    return stack.enter_context(subprocess.Popen(["node", str(Path(__file__).with_name(filename)), *map(str, args)],
                                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8"))


def ask(agent, data):
    print(json.dumps(data), file=agent.stdin, flush=True)
    return json.loads(agent.stdout.readline())


def episode(page, agent, root, task, example, target, trace, expected, present):
    page.mouse.move(0, 0)
    check = observe(page, root, task, example["seed"])
    assert check == example
    reply = ask(agent, dict(target=target, trace=trace))
    for _ in range(2):
        if not reply.get("capture"):
            break
        data = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
        assert data == example["shot"]
        reply = ask(agent, base64.b64encode(data).decode())
    assert reply["frame"] == example["frame_sha256"]
    point = reply["point"]
    assert (point or reply["reason"]) == expected
    assert not page.evaluate("scrollX || scrollY || WOB_DONE_GLOBAL")
    if point and present:
        page.mouse.click(point[0]/2, 50+point[1]/2)
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    return dict(point=point, reason=reply["reason"], done=done, reward=reward)


def run(args):
    rows = [json.loads(x) for x in args.replay.read_bytes().splitlines()] if args.replay else None
    with ExitStack() as stack:
        predictor = None if rows is not None else start(stack, "pointReview.mjs", args.previous, args.current, "live", "--pixels")
        stack.enter_context(patch.dict(os.environ))
        os.environ.pop("DSH_LOCAL_GROUNDING_KEY", None)
        agents = {k:start(stack, "pointReviewTools.mjs", v, k)
                  for k,v in [("baseline",args.previous), ("pixels",args.current), ("checked",args.current)]}
        pw = stack.enter_context(sync_playwright())
        browser = pw.chromium.launch(channel="msedge", headless=True)
        context = browser.new_context(viewport={"width":500, "height":320}, device_scale_factor=2)
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
        page = context.new_page()
        stats = Counter()
        index = 0
        for task in ("click-button", "click-link"):
            page.mouse.move(0,0)
            pool = [observe(page, args.root, task, n) for n in range(args.start,args.start+args.count)]
            for i, ex in enumerate(pool):
                negative = next(q for q in pool[i+1:]+pool[:i] if q["name"] not in ex["visible"])
                for present, donor in [(True,ex),(False,negative)]:
                    inst = donor["instruction"]
                    if predictor:
                        prediction = ask(predictor, dict(image=base64.b64encode(ex["shot"]).decode(),target=inst))
                    else:
                        prediction = rows[index]["prediction"]
                    row = dict(seed=ex["seed"], task=task, present=present, donor=donor["seed"],
                               frame=ex["frame_sha256"], instruction=digest(inst.encode()),prediction=prediction)
                    for name in (agents if i % 2 == 0 else reversed(agents)):
                        trace = prediction["trace"]
                        if name in ("baseline", "pixels"):
                            trace = trace[:prediction["baseCalls"]]
                        outcome = episode(page, agents[name], args.root, task, ex, inst, trace, prediction[name], present)
                        row[name] = outcome
                        if present and outcome["done"] and outcome["reward"] == 1:
                            assert outcome["point"]
                            stats[name+"_reward"] += 1
                        if not present and outcome["point"]:
                            stats[name+"_absent_point"] += 1
                    if rows is None:
                        print(json.dumps(row, separators=(",", ":")),flush=True)
                    else:
                        assert row == rows[index]
                    index += 1
        if rows is not None:
            assert index == len(rows)
            print(json.dumps(dict(pairs=index, **stats)))
        browser.close()
        for agent in [*agents.values(),predictor]:
            if agent:
                agent.stdin.close()
                assert agent.wait(timeout=15) == 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--replay", type=Path)
    parser.add_argument("--start", type=int, default=9200)
    parser.add_argument("--count", type=int, default=16)
    options = parser.parse_args()
    options.root = options.root.resolve()
    if not __debug__ or not 2 <= options.count <= 1000:
        raise RuntimeError("Assertions and 2 to 1000 seeds required")
    run(options)

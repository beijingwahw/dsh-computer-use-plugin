"""Paired headless AX experiment with unchanged MiniWoB++ images and cloned targets."""
import argparse
from collections import Counter
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path

from playwright.sync_api import sync_playwright
from miniWobAbsence import observe
from miniWobPilot import BrowserAX, dispatch, receive
from pointReviewBrowser import start


def run(args):
    rows = [json.loads(line) for line in args.manifest.read_bytes().splitlines()]
    with ExitStack() as stack:
        agents = {mode: start(stack, "miniWobPilot.mjs", package, "--native", "--raw-goal", "--control-identity")
                  for mode, package in [("previous", args.previous), ("current", args.current)]}
        for agent in agents.values():
            assert receive(agent)["ready"]
        pw = stack.enter_context(sync_playwright())
        browser = pw.chromium.launch(channel="msedge", headless=True)
        context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
        page = context.new_page()
        ax = BrowserAX(page, identity=True)
        stats = Counter()
        for row, aria in [(r, a) for r in rows for a in ([False, True] if r["task"] == "click-link" else [False])]:
            if row["seed"] >= 9200 + args.count:
                continue
            task = row["task"] + ("-aria" if aria else "")
            donor = observe(page, args.root, row["task"], row["donor"])
            assert hashlib.sha256(donor["instruction"].encode()).hexdigest() == row["instruction"]
            for kind in (("stable", "replaced") if row["present"] else ("missing",)):
                for mode, agent in agents.items():
                    page.mouse.move(0, 0)
                    case = observe(page, args.root, row["task"], row["seed"])
                    if aria:
                        # Modified fixture only. Do not give the agent a CSS selector or target name.
                        page.locator("span.alink").evaluate_all("els => els.forEach(e => e.setAttribute('role','link'))")
                        assert page.screenshot(clip={"x":0, "y":50, "width":160, "height":160}) == case["shot"]
                    assert case["frame_sha256"] == row["frame"]
                    assert (donor["name"] in case["visible"]) == row["present"]
                    clones = []

                    def queue(req):
                        if kind != "replaced":
                            return True
                        x, y = req["x"], req["y"]
                        before = ax.hit(x / 320, y / 320)
                        page.evaluate("""([x,y]) => {
                          const el = document.elementFromPoint(x/2,50+y/2).closest('button,a,[role=link]');
                          el.replaceWith(el.cloneNode(true));
                        }""", [x, y])
                        shot = page.screenshot(clip={"x":0, "y":50, "width":160, "height":160}, animations="disabled")
                        after = ax.hit(x / 320, y / 320)
                        assert shot == case["shot"] and before.pop("controlToken") != after.pop("controlToken")
                        assert before == after
                        clones.append(True)
                        return True

                    def check(req):
                        if mode == "previous":
                            assert "token" not in req
                            return True
                        # Same five points as the physical service. The browser
                        # adapter uses CDP node IDs in place of Windows UIA IDs.
                        assert req.get("token")
                        return all(ax.hit((req["x"] + dx) / 320, (req["y"] + dy) / 320).get("controlToken") == req["token"]
                                   for dx, dy in [(-3,0),(3,0),(0,-3),(0,3),(0,0)])

                    points, calls, result = dispatch(page, agent, donor["instruction"], 1, ax, queue, check)
                    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
                    accepted = bool(points and done and reward == 1)
                    record = dict(mode=mode, task=task, kind=kind, seed=row["seed"], frame=row["frame"],
                                  instruction=row["instruction"], cloned=len(clones), points=points,
                                  calls=calls, status=result["status"], phase=result.get("phase"), reward=reward,
                                  completed=accepted)
                    stats[mode, task, kind, "n"] += 1
                    stats[mode, task, kind, "click"] += len(points)
                    stats[mode, task, kind, "clone"] += len(clones)
                    stats[mode, task, kind, "success"] += int(accepted)
                    print(json.dumps(record, separators=(",", ":")), file=args.output, flush=True)
        browser.close()
        for agent in agents.values():
            agent.stdin.close()
            assert agent.wait(timeout=15) == 0
        for mode, task, kind in sorted({k[:3] for k in stats}):
            print(mode, task, kind, {k: stats[mode,task,kind,k] for k in ("n","click","clone","success")})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--manifest", type=Path,
                        default=Path("bench/evidence/point-review-2026-12-13/browser.jsonl"))
    parser.add_argument("--count", type=int, default=16)
    parser.add_argument("--output", type=argparse.FileType("x", encoding="utf-8"), required=True)
    run(parser.parse_args())

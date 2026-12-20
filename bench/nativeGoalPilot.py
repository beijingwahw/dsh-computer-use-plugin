"""Offline MiniWoB++ test-split episodes with unmodified instructions and independent rewards."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from playwright.sync_api import sync_playwright
from miniWobPilot import BrowserAX, dispatch, receive

TASKS = ("click-button", "click-button-sequence", "click-test-2", "click-test-transfer",
         "click-checkboxes", "click-checkboxes-transfer", "click-checkboxes-large",
         "click-option", "click-checkboxes-soft")


def episode(page, agent, ax, root, task, seed):
    page.mouse.move(0, 0)
    page.goto((root / (task + ".html")).as_uri())
    page.evaluate("""n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }""", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    instruction = page.evaluate("core.getUtterance()")
    frame = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
    start = time.monotonic()
    points, calls, receipt = dispatch(page, agent, instruction, 16, ax)
    ms = round((time.monotonic() - start) * 1000)
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    return {"task": task, "seed": seed, "instruction": instruction, "frame_sha256": hashlib.sha256(frame).hexdigest(),
            "points": points, "calls": calls, "elapsed_ms": ms, "phase": receipt.get("phase"),
            "status": receipt["status"], "summary": receipt.get("summary"), "done": done,
            "raw_reward": reward, "success": bool(done and reward == 1)}


def run(root, release, start, count, grant, tasks, word_choices=False, reobserve=False):
    cmd = ["node", str(Path(__file__).with_name("miniWobPilot.mjs")), str(release), "--native", "--raw-goal"]
    if grant:
        cmd.append("--fixture-submit")
    if word_choices:
        cmd.append("--word-choices")
    if reobserve:
        cmd.append("--reobserve")
    digest = json.loads((release / ".manifest.json").read_text(encoding="utf8"))["contentDigest"]
    env = dict(os.environ)
    env.pop("DSH_LOCAL_GROUNDING_KEY", None)
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          encoding="utf8", env=env) as agent:
        try:
            if receive(agent) != {"ready": True}:
                raise RuntimeError("Missing handoff")
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True)
                context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
                page = context.new_page()
                ax = BrowserAX(page, with_state=True)
                for task in tasks:
                    for seed in range(start, start + count):
                        record = episode(page, agent, ax, root, task, seed)
                        record.update(adapter="edge-ax", browser=browser.version, digest=digest,
                                      fixture_submit=grant, mode="native_goal", split="test")
                        if reobserve:
                            record["reobserve"] = True
                        if word_choices:
                            record["word_choices"] = True
                        print(json.dumps(record, separators=(",", ":")), flush=True)
                context.close()
                browser.close()
        finally:
            agent.stdin.close()
            agent.wait(timeout=15)
    if agent.returncode:
        raise RuntimeError("Nonzero host exit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path, help="Local miniwob/html/miniwob directory")
    parser.add_argument("--release", type=Path, default=Path("dist"))
    parser.add_argument("--start", type=int, default=500)
    parser.add_argument("--count", type=int, default=20)
    parser.add_argument("--fixture-submit", action="store_true")
    parser.add_argument("--word-choices", action="store_true")
    parser.add_argument("--reobserve", action="store_true")
    parser.add_argument("--tasks", nargs="+", choices=TASKS, default=TASKS)
    opts = parser.parse_args()
    run(opts.root.resolve(), opts.release, opts.start, opts.count, opts.fixture_submit, opts.tasks, opts.word_choices, opts.reobserve)

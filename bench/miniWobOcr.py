"""Run isolated single-click MiniWoB++ trials via the release OCR policy or local vision tool."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from contextlib import nullcontext
import argparse
import os
import base64
import hashlib
import json
import subprocess

from fastapi import FastAPI
from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

from dsh_physical import routes
from dsh_physical.ui_tree import L2OCRBackend


def run(client, page, agent, root, task, seed):
    # A previous click can otherwise change the next trial's hover styling.
    page.mouse.move(0, 0)
    page.goto((root / (task + ".html")).as_uri())
    page.evaluate("""n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }""", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    if page.evaluate("scrollX !== 0 || scrollY !== 0"):
        raise RuntimeError("Browser scrolled outside the MiniWoB action viewport")
    instruction = page.evaluate("core.getUtterance()")
    # Fixed MiniWoB action viewport (CSS pixels), exclude the 50px instruction banner.
    clip = {"x": 0, "y": 50, "width": 160, "height": 160}
    shot = page.screenshot(clip=clip, animations="disabled")
    for _ in range(5):
        page.wait_for_timeout(100)
        next_shot = page.screenshot(clip=clip, animations="disabled")
        if next_shot == shot:
            break
        shot = next_shot
    else:
        return {"task": task, "seed": seed, "frame_sha256": None, "instruction_sha256": None,
                "raw_reward": None, "done": False, "click": False, "success": False, "fault": "unstable"}
    identity = hashlib.sha256(shot).hexdigest()
    evidence = {}
    if client is None:
        query = {"instruction": instruction, "image": base64.b64encode(shot).decode()}
        print(json.dumps(query), file=agent.stdin, flush=True)
        reply = json.loads(agent.stdout.readline())
        if reply.get("sample") is True:
            sample = page.screenshot(clip=clip, animations="disabled")
            print(json.dumps({"image": base64.b64encode(sample).decode()}), file=agent.stdin, flush=True)
            reply = json.loads(agent.stdout.readline())
        point, reason = reply["point"], reply["reason"]
        if "evidence" in reply:
            evidence["evidence"] = reply["evidence"]
        width, height, observation = 1, 1, identity
    else:
        response = client.post("/v1/ocr_image", json={"image_base64": base64.b64encode(shot).decode()})
        receipt = response.json()["data"]
        if receipt["image_sha256"] != identity:
            raise ValueError("frame identity mismatch")
        words = [{"label": e["name"], "score": e.get("score"), "rect": e["rect"], "kind": e.get("score_kind")}
                 for e in receipt["elements"]]
        width, height = receipt["width"], receipt["height"]
        query = {"instruction": instruction, "words": words, "width": width, "height": height}
        print(json.dumps(query), file=agent.stdin, flush=True)
        point = json.loads(agent.stdout.readline())
        reason = None if point else "no-point"
        observation = hashlib.sha256(json.dumps(words, sort_keys=True).encode()).hexdigest()
    if point and page.evaluate("WOB_DONE_GLOBAL"):
        point, reason = None, "episode-ended"
    if point and (page.evaluate("scrollX !== 0 || scrollY !== 0")
                  or page.screenshot(clip=clip, animations="disabled") != shot):
        point, reason = None, "frame-changed"
    if point and not (0 <= point[0] < width and 0 <= point[1] < height):
        raise ValueError("Out-of-view point")
    if point:
        page.mouse.click(point[0] * 160 / width, 50 + point[1] * 160 / height)
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    return {"task": task, "seed": seed, "frame_sha256": identity,
            "instruction_sha256": hashlib.sha256(instruction.encode()).hexdigest(),
            "raw_reward": reward, "done": done, "withheld": reason,
            "observation_sha256": observation, **evidence,
            "click": point is not None, "success": bool(point and done and reward == 1)}


def main(root, release, start, trials, vision=False, extra=False, context_check=False):
    if vision:
        service, transport = nullcontext(), nullcontext()
    else:
        app = FastAPI()
        app.include_router(routes.router)
        funnel = SimpleNamespace(l2=L2OCRBackend("windows-ocr", ["en", "ch"]))
        service, transport = patch.dict(routes._controllers, {"funnel": funnel}, clear=True), TestClient(app)
    tasks = ("click-button", "click-link", "click-tab")
    if extra:
        tasks += ("click-dialog", "click-color", "click-shape")
    program = "bench/miniWobVision.mjs" if vision else "bench/screenspotV2.mjs"
    agent_env = os.environ.copy()
    agent_env["DSH_BENCH_CONTEXT"] = "1" if context_check else "0"
    with patch.dict(os.environ):
        os.environ.pop("DSH_LOCAL_GROUNDING_KEY", None)
        with service, transport as client, sync_playwright() as pw:
            run_browser(pw, client, program, release, root, start, trials, tasks, agent_env)


def run_browser(pw, client, program, release, root, start, trials, tasks, agent_env):
    browser = pw.chromium.launch(channel="msedge", headless=True)
    # Use the package's WINDOW_WIDTH / WINDOW_HEIGHT. A task-sized viewport
    # auto-scrolls when jQuery focuses a dialog and can expose the reward pane.
    context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith("file:") else route.abort())
    page = context.new_page()
    with subprocess.Popen(["node", program, str(release)], text=True, env=agent_env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as agent:
        try:
            for task in tasks:
                for seed in range(start, start + trials):
                    print(json.dumps(run(client, page, agent, root, task, seed)), flush=True)
        finally:
            agent.stdin.close()
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="Installed miniwob/html/miniwob directory")
    parser.add_argument("--release", type=Path, default=Path("dist"))
    parser.add_argument("--start", type=int, default=20)
    parser.add_argument("--trials", type=int, default=20)
    parser.add_argument("--vision", action="store_true", help="Use the local two-view release tool")
    parser.add_argument("--context", action="store_true", help="Enable an offset full view on disagreement with --vision")
    parser.add_argument("--extra", action="store_true", help="Also run dialog, color and shape trials")
    args = parser.parse_args()
    if not 1 <= args.trials <= 1000:
        parser.error("trials must be between 1 and 1000")
    if args.context and not args.vision:
        parser.error("--context requires --vision")
    main(args.root.resolve(), args.release, args.start, args.trials, args.vision, args.extra, args.context)

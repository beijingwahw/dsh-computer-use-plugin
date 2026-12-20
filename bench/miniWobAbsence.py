"""Unanswerable query audit on public MiniWoB++ frames. No input events are dispatched."""
import argparse
import base64
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from unittest.mock import patch

from playwright.sync_api import sync_playwright


def observe(page, root, task, seed):
    page.goto((root / (task + ".html")).as_uri())
    page.evaluate("n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    instruction = page.evaluate("core.getUtterance()")
    clip = {"x": 0, "y": 50, "width": 160, "height": 160}
    shot = page.screenshot(clip=clip, animations="disabled")
    for _ in range(5):
        page.wait_for_timeout(100)
        fresh = page.screenshot(clip=clip, animations="disabled")
        if shot == fresh:
            break
        shot = fresh
    else:
        raise ValueError("unstable input")
    if page.evaluate("scrollX || scrollY || WOB_DONE_GLOBAL"):
        raise ValueError("shifted or expired input")
    # DOM text is used only to construct a guaranteed negative. It is never sent
    # to the predictor. Exclude even substring matches regardless of case.
    visible = page.locator("#area").inner_text().casefold()
    match = re.fullmatch(r'Click on the (?:link )?"([^"]+)"(?: button)?\.', instruction)
    if not match or match[1].casefold() not in visible:
        raise ValueError("unrecognized positive example")
    return {"seed": seed, "name": match[1].casefold(), "visible": visible, "shot": shot,
            "instruction": instruction, "frame_sha256": hashlib.sha256(shot).hexdigest()}


def make_queries(root):
    result = []
    with patch.dict(os.environ):
        os.environ.pop("DSH_LOCAL_GROUNDING_KEY", None)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", headless=True)
            context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
            context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
            page = context.new_page()
            for task in ("click-button", "click-link"):
                pool = [observe(page, root, task, s) for s in range(60, 80)]
                for i, example in enumerate(pool):
                    candidates = pool[i + 1:] + pool[:i]
                    donor = next(q for q in candidates if q["name"] not in example["visible"])
                    result.append((task, example, donor))
            browser.close()
    return result


def run(root):
    cases = make_queries(root)
    payload, metadata = [], []
    for task, example, donor in cases:
        image = base64.b64encode(example["shot"]).decode("ascii")
        for kind, q in (("present", example), ("missing", donor)):
            utterance = q["instruction"]
            payload.append(json.dumps({"instruction": utterance, "image": image}))
            metadata.append({"task": task, "seed": example["seed"], "kind": kind,
                             "instruction_seed": q["seed"], "frame_sha256": example["frame_sha256"],
                             "instruction_sha256": hashlib.sha256(utterance.encode()).hexdigest()})
    child = subprocess.run(["node", "--import", "./test/register.mjs", "bench/pointGrounding.mjs"],
                           input=("\n".join(payload) + "\n").encode("utf8"),
                           stdout=subprocess.PIPE, timeout=600, check=True)
    totals, trials = {}, []
    for meta, line in zip(metadata, child.stdout.splitlines(), strict=True):
        reply = json.loads(line)
        trials.append({**meta, **reply})
        for group in (meta["kind"], meta["task"] + "_" + meta["kind"]):
            bucket = totals.setdefault(group, {"single": Counter(), "checked": Counter()})
            for arm in bucket:
                point = reply[arm]
                if isinstance(point, list):
                    if len(point) != 2 or any(type(n) is not int or not 0 <= n < 320 for n in point):
                        raise ValueError("Invalid pixel")
                    bucket[arm]["proposed"] += 1
                elif point in ("refused", "disagreement"):
                    bucket[arm][point] += 1
                else:
                    raise ValueError("Transport or prediction fault: " + str(point))
    return {"scope": "presence control, missing label audit, proposals only", "totals": totals, "trials": trials}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    print(json.dumps(run(parser.parse_args().root.resolve()), indent=2))

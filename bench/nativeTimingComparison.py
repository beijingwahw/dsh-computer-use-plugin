"""Counterbalanced delayed tasks: two independent raw calls versus one staged call."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import time
from unittest.mock import patch

import nativeTransitionPilot as pilot
from miniWobPilot import BrowserAX, dispatch, receive, sync_playwright


def separate(page, agent, instruction, limit, ax):
    match = re.fullmatch(r"Click button (\w+), wait ([123]) seconds?, then click button (\w+)\.", instruction)
    if not match:
        raise ValueError("Not a two-button timing instruction")
    points, calls, records = [], Counter(), []
    for index, label in enumerate((match[1], match[3])):
        if index:
            time.sleep(int(match[2]))
        ps, counts, receipt = dispatch(page, agent, f"Click button {label}.", 1, ax)
        points.extend(ps)
        calls.update(counts)
        records.append(receipt["status"])
        if receipt["status"] != "SUCCESS" or len(ps) != 1:
            break
    return points, calls, {"status": "SUCCESS" if records == ["SUCCESS", "SUCCESS"] else "FAILED",
                           "summary": records}


def run(pages, release):
    cmd = ["node", str(Path(__file__).with_name("miniWobPilot.mjs")), str(release),
           "--native", "--raw-goal", "--transitions"]
    digest = json.loads((release / ".manifest.json").read_bytes())["contentDigest"]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8") as agent:
        try:
            if receive(agent) != {"ready": True}:
                raise RuntimeError("Missing host")
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True)
                ctx = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
                page = ctx.new_page()
                ax = BrowserAX(page, with_state=True)
                for seed in range(1900, 1924):
                    for method in (("split", "staged") if seed % 2 == 0 else ("staged", "split")):
                        with patch.object(pilot, "dispatch", separate if method == "split" else dispatch):
                            row = pilot.episode(page, ax, agent, "button-delay", seed, pages)
                        row.update(browser=browser.version, enabled=True, method=method, digest=digest)
                        print(json.dumps(row, separators=(",", ":")), flush=True)
                browser.close()
        finally:
            agent.stdin.close()
            agent.wait(timeout=15)
        if agent.returncode:
            raise RuntimeError("Unexpected host exit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("pages", type=Path)
    parser.add_argument("--release", type=Path, default=Path("dist"))
    args = parser.parse_args()
    run(args.pages.resolve(), args.release.resolve())

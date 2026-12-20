"""Paired observation-boundary experiment with a private Win32 source and offline Edge."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright
from miniWobPilot import BrowserAX, receive
from nativeTransferPilot import NativeSource, episode


@contextmanager
def agent(release, shared):
    host = Path(__file__).with_name("nativeTransferHost.mjs")
    cmd = ["node", str(host), str(release), "--readback-audit"]
    if shared:
        cmd.append("--batch-readback")
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") as child:
        try:
            if receive(child) != {"ready": True}:
                raise RuntimeError("Host failed to start")
            yield child
        finally:
            child.stdin.close()
            if child.wait(timeout=10) != 0:
                raise RuntimeError("Host failed to exit")


def run(task, release, start, count):
    if not __debug__ or count <= 0:
        raise ValueError("Requires checks and positive count")
    with agent(release, False) as separate, agent(release, True) as shared:
        with NativeSource() as source, ThreadPoolExecutor(1) as pool, sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu"])
            context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
            context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
            page = context.new_page()
            ax = BrowserAX(page, True)
            for offset in range(count):
                conditions = ["original", "inverse", "matched"]
                if offset % 3 == 0:
                    conditions += ["one-step", "single-edit", "source-drift", "target-drift", "probe-drift"]
                for i, condition in enumerate(conditions):
                    order = (separate, shared) if (offset + i) % 2 == 0 else (shared, separate)
                    for child in order:
                        row = episode(child, source, pool, page, ax, task, start + offset, condition)
                        print(json.dumps(row), flush=True)
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", type=Path)
    parser.add_argument("release", type=Path)
    parser.add_argument("start", type=int)
    parser.add_argument("count", type=int)
    args = parser.parse_args()
    run(args.task.resolve(), args.release, args.start, args.count)

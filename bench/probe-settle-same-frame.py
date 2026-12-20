"""Measure real region settlement against a caller-supplied prior screen.py.

Run locally with a trusted baseline from this project. No image or fingerprint
is written. The two implementations share the interpreter and screen pool.
"""
import argparse
import asyncio
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import platform
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python_service"))
from dsh_physical import screen
from dsh_physical.config import ScreenshotConfig

REGION = {"x": 0.02, "y": 0.05, "width": 0.15, "height": 0.1}


def load_previous(path):
    spec = importlib.util.spec_from_file_location("dsh_physical._previous_screen", path)
    previous = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = previous
    spec.loader.exec_module(previous)
    return previous


async def observe(module):
    capture = module.ScreenCapture(ScreenshotConfig(transport="base64", backend="gdi"))
    real_capture = capture._capture_image
    calls = 0

    def count(*args, **kwargs):
        nonlocal calls
        calls += 1
        return real_capture(*args, **kwargs)

    capture._capture_image = count
    start = perf_counter()
    result = await capture.wait_stable(settle_region=REGION, poll_ms=150, max_wait_ms=1200)
    return dict(ms=round(1000 * (perf_counter() - start), 2), captures=calls,
                stable=result["stable"], polls=result["polls"])


async def compare(previous):
    modules = {"previous": previous, "current": screen}
    samples = {key: [] for key in modules}
    for module in modules.values():
        await observe(module)
    for index in range(20):
        for key in list(modules)[::1 if index % 2 == 0 else -1]:
            samples[key].append(await observe(modules[key]))
    report = dict(platform=platform.system(), python=platform.python_version(),
                  region=REGION, backend="gdi", order="alternating AB/BA after one warmup each")
    for key, rows in samples.items():
        times = sorted(row["ms"] for row in rows)
        digest = hashlib.sha256(Path(modules[key].__file__).read_bytes()).hexdigest()
        report[key] = dict(sourceSha256=digest, samples=rows, p50=times[9],
                           p95=times[math.ceil(len(times) * 0.95) - 1],
                           stable=sum(row["stable"] for row in rows))
    print(json.dumps(report, indent=2))
    if not all(row["stable"] for rows in samples.values() for row in rows):
        raise SystemExit("Unstable screen during comparison")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="trusted previous screen.py")
    args = parser.parse_args()
    if os.environ.get("DSH_PHYSICAL_TEST_SCREEN") == "1" or platform.system() != "Windows":
        parser.error("real Windows desktop required")
    asyncio.run(compare(load_previous(args.baseline)))

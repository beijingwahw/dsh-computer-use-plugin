#!/usr/bin/env python3
"""Read-only local probe for the D-G59 window inventory contract."""
from __future__ import annotations

import asyncio
import json
import re
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVICE_ROOT = ROOT / "python_service"
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from dsh_physical.config import WindowConfig  # noqa: E402
from dsh_physical.window import WindowManager  # noqa: E402

OUT = ROOT / "bench" / "evidence" / "window-identity-inventory" / "probe.json"
WINDOW_ID = re.compile(r"win32:[1-9][0-9]{0,9}")


async def main() -> int:
    started = time.perf_counter()
    error = None
    try:
        result = await WindowManager(WindowConfig(backend="pygetwindow")).list_windows()
    except Exception as caught:  # evidence must record honest failure
        error = caught
        result = {"method": "native", "windows": []}
    elapsed_ms = round((time.perf_counter() - started) * 1000)

    windows = result.get("windows", [])
    ids = [item.get("window_id") for item in windows]
    canonical = all(isinstance(value, str) and WINDOW_ID.fullmatch(value) for value in ids)
    unique = len(ids) == len(set(ids))
    titled = [item for item in windows if isinstance(item.get("title"), str) and item["title"].strip()]
    title_counts = Counter(item["title"].strip() for item in titled)
    pid_counts = Counter(item.get("process_id") for item in windows if item.get("process_id") is not None)
    process_paths = sum(isinstance(item.get("process_path"), str) and bool(item["process_path"].strip()) for item in windows)
    process_names = sorted({item.get("process_name") for item in windows if item.get("process_name")})
    passed = error is None and bool(windows) and canonical and unique

    report = {
        "status": "PASS" if passed else "FAIL",
        "scope": "production WindowManager.list_windows read-only local enumeration",
        "elapsed_ms": elapsed_ms,
        "error": None if error is None else f"{type(error).__name__}: {error}",
        "window_count": len(windows),
        "blank_title_count": len(windows) - len(titled),
        "duplicate_title_groups": sum(1 for count in title_counts.values() if count > 1),
        "same_process_multi_window_groups": sum(1 for count in pid_counts.values() if count > 1),
        "canonical_unique_window_ids": canonical and unique,
        "process_path_coverage": process_paths,
        "process_names": process_names,
        "boundary": {
            "read_only": True,
            "activation_attempted": False,
            "window_switch_attempted": False,
            "raw_titles_recorded": False,
            "raw_process_paths_recorded": False,
            "fresh_desktop_host_end_to_end_run": False,
            "cross_platform_inventory": False,
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

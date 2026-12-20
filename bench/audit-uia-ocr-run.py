"""Summarize UIA/OCR evidence from a dsh-drive task hist.jsonl.

Usage:
  python bench/audit-uia-ocr-run.py bench/results/<run>/<suite>/<task>

The report intentionally omits typed control values and OCR text snippets.
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path


def parse_json(text: str):
    try:
        return json.loads(text)
    except (TypeError, json.JSONDecodeError):
        return None


def center_of(location: str):
    marker = "center=("
    if marker not in location:
        return None
    tail = location.split(marker, 1)[1]
    values = tail.split(")", 1)[0].split(",")
    try:
        return [float(values[0]), float(values[1])]
    except (ValueError, IndexError):
        return None


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: audit-uia-ocr-run.py <task-dir>", file=sys.stderr)
        return 2
    task_dir = Path(sys.argv[1])
    hist = task_dir / "hist.jsonl"
    if not hist.exists():
        print(json.dumps({"status": "FAILED", "reason": "hist.jsonl missing", "task_dir": str(task_dir)}))
        return 1

    calls = Counter()
    errors = []
    type_text = []
    find_text = []
    read_text = []
    screenshots = []
    pending = {}
    with hist.open("r", encoding="utf-8") as handle:
        for line in handle:
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            kind = row.get("kind")
            if kind == "call":
                name = row.get("name")
                calls[name] += 1
                pending[(row.get("turn"), row.get("step"))] = row
                continue
            if kind != "result":
                continue
            call = pending.pop((row.get("turn"), row.get("step")), None)
            if not call:
                continue
            name = call.get("name")
            payload = parse_json(row.get("text", ""))
            seq = row.get("seq")
            step = row.get("step")
            if row.get("isError"):
                errors.append({"seq": seq, "step": step, "tool": name, "text": str(row.get("text", ""))[:500]})
            if name == "take_screenshot":
                anchor = (payload or {}).get("state_anchor", {}) if isinstance(payload, dict) else {}
                screenshots.append({
                    "seq": seq,
                    "step": step,
                    "foreground_window": anchor.get("foreground_window"),
                    "unchanged": anchor.get("unchanged"),
                })
            elif name == "type_text" and isinstance(payload, dict):
                anchor = payload.get("state_anchor", {})
                type_text.append({
                    "seq": seq,
                    "step": step,
                    "status": payload.get("status"),
                    "char_count": anchor.get("char_count"),
                    "effect_detected": (anchor.get("effect") or {}).get("detected") if isinstance(anchor.get("effect"), dict) else None,
                    "focus_source": (anchor.get("effect") or {}).get("focus_source") if isinstance(anchor.get("effect"), dict) else None,
                    "uia_value_match": anchor.get("uia_value_match"),
                    "typed_semantic": {
                        key: (anchor.get("typed_semantic") or {}).get(key)
                        for key in ("confirmed", "scope", "matched", "source", "reason", "control_type")
                    } if isinstance(anchor.get("typed_semantic"), dict) else None,
                    "verified_fact": anchor.get("verified_fact"),
                })
            elif name == "find_text" and isinstance(payload, dict):
                anchor = payload.get("state_anchor", {})
                locations = anchor.get("locations", []) if isinstance(anchor, dict) else []
                find_text.append({
                    "seq": seq,
                    "step": step,
                    "keyword": anchor.get("keyword") if isinstance(anchor, dict) else None,
                    "matches": anchor.get("matches") if isinstance(anchor, dict) else None,
                    "centers": [center_of(item) for item in locations if isinstance(item, str)],
                })
            elif name == "read_text" and isinstance(payload, dict):
                anchor = payload.get("state_anchor", {})
                read_text.append({
                    "seq": seq,
                    "step": step,
                    "scope": anchor.get("scope") if isinstance(anchor, dict) else None,
                    "text_found": anchor.get("text_found") if isinstance(anchor, dict) else None,
                    "char_count": anchor.get("char_count") if isinstance(anchor, dict) else None,
                })

    summary_path = task_dir.parent / "summary.json"
    summary = parse_json(summary_path.read_text(encoding="utf-8")) if summary_path.exists() else None
    report = {
        "status": "PASS",
        "task_dir": str(task_dir),
        "run_summary": {
            "runId": (summary or {}).get("runId"),
            "elapsedMs": (summary or {}).get("elapsedMs"),
            "totals": (summary or {}).get("totals"),
        },
        "tool_calls": dict(sorted(calls.items())),
        "type_text": type_text,
        "find_text": find_text,
        "read_text": read_text,
        "screenshots": screenshots,
        "errors": errors,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

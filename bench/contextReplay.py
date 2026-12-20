"""Rerun every ScreenSpot-v2 disagreement on fresh first, crop and (if needed) context views.

This is a diagnostic cohort, not a new run of the full dataset. The selection
uses only the frozen verifier decisions. The predictor never receives prior
coordinates, task IDs, platform, label boxes, or the reason a row was selected.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

from contextGrounding import digest, paired_run, validate
from pointGrounding import tasks
from screenspotV2 import IMAGES, outcome, verify

BASE = Path(__file__).parent / "evidence/local-vision-2026-12-13"
FROZEN = "8dbd668ed421602bcdf0ae4b70ad7e634509b925f9d55abe30d3fab2bbdf9208"


def cohort(data):
    all_rows = tasks(data)
    frozen = verify(BASE / "points.jsonl", FROZEN)
    old = list(map(json.loads, frozen.read_bytes().splitlines()[1:]))
    sizes = list(map(json.loads, (BASE / "ocr-vote.jsonl").read_bytes().splitlines()[1:]))
    if digest(BASE / "ocr-vote.jsonl") != json.loads((BASE / "protocol.json").read_bytes())["evidence_sha256"]["ocr-vote.jsonl"]:
        raise ValueError("Unexpected frame metadata")
    selected = []
    for i, ((platform, task), sample, size) in enumerate(zip(all_rows, old, sizes, strict=True)):
        if sample["row"] != i or size["row"] != i:
            raise ValueError("Broken input pairing")
        if sample["checked"] == "disagreement":
            selected.append((i, platform, task, sample["single"], size["screen"]))
    if len(selected) != 339:
        raise ValueError("Different disagreement set")
    return selected


def predict(data, dest, selected):
    import duckdb
    names = {item[2]["img_filename"] for item in selected}
    frames = {}
    for i, expected in enumerate(IMAGES):
        path = verify(data / f"test-{i:05d}-of-00002.parquet", expected)
        images = duckdb.read_parquet(str(path)).project("file_name, image.bytes").execute()
        while entry := images.fetchone():
            name, image = entry
            if name in names and frames.setdefault(name, image) != image:
                raise ValueError("Ambiguous screenshot")
    if names != frames.keys():
        raise ValueError("Missing screenshot")
    inputs = [(i, r["instruction"], r["img_filename"], size) for i, _, r, _, size in selected]
    paired_run(dest, {"frozen": FROZEN, "images": IMAGES}, inputs, frames.__getitem__)


def score(dest, selected):
    header, *records = map(json.loads, dest.read_bytes().splitlines())
    if header["frozen"] != FROZEN or header["images"] != IMAGES:
        raise ValueError("Incompatible run")
    groups = {}
    for (i, platform, task, original, size), rec in zip(selected, records, strict=True):
        validate(rec, i, size)
        def label(key):
            p = rec[key]
            return outcome(p if isinstance(p, list) else None, task["bbox"])
        for group in ("overall", platform, task["data_type"]):
            counts = groups.setdefault(group, Counter())
            counts["total"] += 1
            counts["same_first_point"] += rec["single"] == original
            counts["repeated_disagreement"] += rec["strict"] == "disagreement"
            counts["same_first_and_disagreement"] += rec["single"] == original and rec["strict"] == "disagreement"
            for key in ("single", "strict", "context"):
                counts[key + "_" + label(key)] += 1
            if rec["evidence"] == "context-agreement":
                counts["restored_" + label("context")] += 1
                if rec["single"] == original:
                    counts["matched_restored_" + label("context")] += 1
    return {"sha256": digest(dest), **header, "groups": groups}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("--score-only", action="store_true")
    args = parser.parse_args()
    selected = cohort(args.data)
    if not args.score_only:
        predict(args.data, args.dest, selected)
    print(json.dumps(score(args.dest, selected), indent=2))

"""Paired, offline ScreenSpot-v2 evaluation of the actual point-grounding client."""
import argparse
import base64
from collections import Counter
import json
from pathlib import Path
import subprocess

import duckdb
from screenspotV2 import IMAGES, LABELS, digest, outcome, verify


def tasks(data):
    rows = []
    for split, sha in LABELS.items():
        path = verify(data / f"screenspot_{split}_v2.json", sha)
        rows.extend((split, t) for t in json.loads(path.read_bytes()))
    if len(rows) != 1272:
        raise ValueError("Unexpected cohort")
    return rows


def provenance():
    return {path: digest(Path(path)) for path in
            ["src/vlm/pointGrounding.ts", "bench/pointGrounding.mjs", "src/perceptualHash.ts"]}


def predict(data, dest, rows):
    # Keep the public dataset order. Different queries can share one frame.
    frames = {}
    for i, expected in enumerate(IMAGES):
        path = verify(data / f"test-{i:05d}-of-00002.parquet", expected)
        images = duckdb.read_parquet(str(path)).project("file_name, image.bytes").execute()
        while row := images.fetchone():
            key, pixels = row
            if frames.setdefault(key, pixels) != pixels:
                raise ValueError("Ambiguous image identity")
    header = {"predictor": provenance(), "labels": LABELS, "images": IMAGES}
    if not dest.exists():
        with dest.open("x", encoding="utf8", newline="\n") as f:
            print(json.dumps(header), file=f)
    lines = dest.read_bytes().splitlines()
    if not lines or json.loads(lines[0]) != header:
        raise ValueError("Incompatible checkpoint")
    offset = len(lines) - 1
    if offset >= len(rows):
        return
    cmd = ["node", "--import", "./test/register.mjs", "bench/pointGrounding.mjs"]
    with dest.open("a", encoding="utf8", newline="\n") as f, subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        try:
            for idx in range(offset, len(rows)):
                task = rows[idx][1]
                image = base64.b64encode(frames[task["img_filename"]]).decode("ascii")
                query = {"image": image, "instruction": task["instruction"]}
                child.stdin.write((json.dumps(query) + "\n").encode("utf8"))
                child.stdin.flush()
                answer = json.loads(child.stdout.readline())
                print(json.dumps({"row": idx, **answer}, separators=(",", ":")), file=f, flush=True)
                if idx % 25 == 0:
                    print(f"{idx + 1}/{len(rows)}", flush=True)
            child.stdin.close()
            if child.wait(timeout=30):
                raise RuntimeError("Grounding subprocess failed")
        finally:
            if child.poll() is None:
                child.kill()


def score(dest, rows):
    lines = dest.read_bytes().splitlines()
    header = json.loads(lines[0])
    if header["labels"] != LABELS or header["images"] != IMAGES or len(lines) != len(rows) + 1:
        raise ValueError("Invalid or incomplete input")
    groups, reasons, times = {}, {"single": Counter(), "checked": Counter()}, []
    for idx, ((split, task), line) in enumerate(zip(rows, lines[1:], strict=True)):
        p = json.loads(line)
        if p["row"] != idx or isinstance(p["checked"], list) and p["single"] != p["checked"]:
            raise ValueError("Invalid pairing")
        pair = []
        for arm in ["single", "checked"]:
            point = p[arm]
            if isinstance(point, str):
                reasons[arm][point] += 1
                point = None
            elif not isinstance(point, list) or len(point) != 2 or not all(type(x) is int and x >= 0 for x in point):
                raise ValueError("Invalid point")
            pair.append(outcome(point, task["bbox"]))
        times.append((p["single_ms"], p["total_ms"]))
        kind = task["data_type"]
        for key in ("overall", split, kind, f"{split}_{kind}"):
            bucket = groups.setdefault(key, {"single": Counter(), "checked": Counter(), "paired": Counter()})
            bucket["single"][pair[0]] += 1
            bucket["checked"][pair[1]] += 1
            bucket["paired"]["->".join(pair)] += 1
    timing = {}
    for arm, values in zip(["single", "paired"], zip(*times)):
        v = sorted(values)
        timing[arm] = {"median_ms": v[len(v) // 2], "p95_ms": v[int(len(v) * .95)]}
    return {"predictions_sha256": digest(dest), **header, "reasons": reasons,
            "timing": timing, "groups": groups}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--predictions", type=Path, required=True)
    parser.add_argument("--score-only", action="store_true")
    args = parser.parse_args()
    cohort = tasks(args.data)
    if not args.score_only:
        predict(args.data, args.predictions, cohort)
    print(json.dumps(score(args.predictions, cohort), ensure_ascii=False, indent=2))

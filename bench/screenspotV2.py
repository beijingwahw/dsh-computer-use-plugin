"""ScreenSpot-v2 single-step replay. Run from the repo root with python_service on PYTHONPATH."""
import argparse
from collections import Counter
import math
import subprocess
import asyncio
import hashlib
import io
import json
import time
from pathlib import Path

import duckdb
from PIL import Image

from dsh_physical.ui_tree import L2OCRBackend


async def extract(paths, dest, backend, limit):
    engine = L2OCRBackend(backend, ["en", "ch"])
    seen = set()
    with dest.open("x", encoding="utf-8") as out:
        for path in paths:
            rows = duckdb.read_parquet(str(path)).project("file_name, image.bytes").execute()
            while row := rows.fetchone():
                key, data = row
                if key in seen:
                    continue
                seen.add(key)
                with Image.open(io.BytesIO(data)) as image:
                    width, height = image.size
                start = time.perf_counter()
                elements, fault = await engine.extract(data)
                ms = round(1000 * (time.perf_counter() - start), 3)
                record = {
                    "file": key, "sha256": hashlib.sha256(data).hexdigest(),
                    "width": width, "height": height, "ms": ms, "backend": backend,
                    "language": getattr(engine._engine, "language", None),
                    "fault": fault, "elements": [
                        {"label": el.name, "rect": el.rect, "score": el.score, "kind": el.score_kind} for el in elements
                    ],
                }
                print(json.dumps(record, ensure_ascii=False, allow_nan=False), file=out, flush=True)
                if len(seen) % 50 == 0:
                    print(len(seen), flush=True)
                if limit and len(seen) >= limit:
                    return



LABELS = {
    "desktop": "96f494e0b28eead9187c67794b02bde63350b9cb753acc5fc0384fa77c7182a4",
    "web": "3e89e245d69f56a8e8f430917dc02f95b6fc36f8c8f2836c2cafe4dad10e823d",
    "mobile": "fdd1595b64179e31407eed5929fa12e80adc6ba2ee372a3802d36da379ea1825",
}
IMAGES = [
    "f28b470234079fa0473e9c97bf6471eab548d517883b82b6eca926a25785e00c",
    "e41f2cbc0fc036f5fa51297219b1e183ac5a175e7cdc6b27f9b267bca0fdf4a5",
]


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            sha.update(block)
    return sha.hexdigest()


def verify(path, expected):
    if digest(path) != expected:
        raise ValueError(f"Dataset digest mismatch: {path}")
    return path


def observations(paths, cache):
    frames = {}
    with cache.open(encoding="utf-8") as stream:
        for line in stream:
            frame = json.loads(line)
            if frame["file"] in frames:
                raise ValueError("Repeated frame")
            frames[frame["file"]] = frame
    if len(frames) != 730 or len({(f["backend"], f["language"]) for f in frames.values()}) != 1:
        raise ValueError("Expected one backend and all 730 frame names")
    # Revalidate image identities. The cache is a local measurement, not a signed attestation.
    seen = set()
    for path in paths:
        rows = duckdb.read_parquet(str(path)).project("file_name, image.bytes").execute()
        while row := rows.fetchone():
            name, data = row
            frame = frames[name]
            with Image.open(io.BytesIO(data)) as image:
                if (hashlib.sha256(data).hexdigest() != frame["sha256"]
                        or image.size != (frame["width"], frame["height"])):
                    raise ValueError("Mismatched image in OCR cache")
            seen.add(name)
    if frames.keys() != seen:
        raise ValueError("Frame coverage mismatch")
    return frames


def predict(release, queries):
    program = Path(__file__).with_suffix(".mjs")
    result = subprocess.run(["node", str(program), str(release)], input=queries,
                            stdout=subprocess.PIPE, check=True, timeout=180)
    points = [json.loads(line) for line in result.stdout.splitlines()]
    if len(points) != 1272:
        raise ValueError("Prediction count mismatch")
    return points, hashlib.sha256(result.stdout).hexdigest()


def outcome(point, box):
    if point is None:
        return "no_point"
    px, py = point
    if not math.isfinite(px) or not math.isfinite(py):
        raise ValueError("Nonfinite prediction")
    x, y, w, h = box
    return "hit" if x <= px <= x + w and y <= py <= y + h else "miss"


def evaluate(args, paths):
    frames = observations(paths, args.cache)
    tasks = []
    for split, sha in LABELS.items():
        path = verify(args.data / f"screenspot_{split}_v2.json", sha)
        tasks.extend((split, task) for task in json.loads(path.read_bytes()))
    queries = []
    for _, task in tasks:
        f = frames[task["img_filename"]]
        queries.append(json.dumps({
            "instruction": task["instruction"], "width": f["width"], "height": f["height"],
            "words": [] if f["fault"] else f["elements"],
        }))
    payload = ("\n".join(queries) + "\n").encode()
    # Only after the two prediction streams have closed do we score the target boxes.
    results, provenance = {}, {}
    for arm, release in [("before", args.baseline), ("after", args.release)]:
        predictions, sha = predict(release, payload)
        results[arm] = [outcome(p, task["bbox"]) for p, (_, task) in zip(predictions, tasks, strict=True)]
        provenance[arm] = {
            "predictions_sha256": sha,
            "modules": {f.name: digest(f) for f in sorted((release / "autonomy").glob("*.js"))
                        if f.stem in ("policyEngine", "policyEngineUtil", "clickTarget")},
        }
    groups = {}
    for i, (split, task) in enumerate(tasks):
        for key in ("overall", split, task["data_type"], f"{split}_{task['data_type']}"):
            bucket = groups.setdefault(key, {"before": Counter(), "after": Counter(), "paired": Counter()})
            for arm, outcomes in results.items():
                bucket[arm][outcomes[i]] += 1
            bucket["paired"][results["before"][i] + "_to_" + results["after"][i]] += 1
    latencies = sorted(f["ms"] for f in frames.values())
    first = next(iter(frames.values()))
    return {
        "scope": "ScreenSpot-v2 / L2 OCR + PolicyEngine / one click / no VLM or input execution",
        "annotations_sha256": LABELS, "parquet_sha256": IMAGES,
        "cache_sha256": digest(args.cache), "queries_sha256": hashlib.sha256(payload).hexdigest(),
        "ocr": {"backend": first["backend"], "language": first["language"], "frames": len(frames),
                "faults": sum(f["fault"] is not None for f in frames.values()),
                "p50_ms": latencies[math.ceil(len(latencies) * .50) - 1],
                "p95_ms": latencies[math.ceil(len(latencies) * .95) - 1]},
        "provenance": provenance, "groups": groups,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["ocr", "compare"])
    parser.add_argument("data", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--backend", choices=["windows-ocr", "rapidocr"], default="windows-ocr")
    parser.add_argument("--limit", type=int, default=0, help="first N images for latency probes only")
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--release", type=Path, default=Path("dist"))
    args = parser.parse_args()
    shards = [verify(args.data / f"test-{i:05d}-of-00002.parquet", sha) for i, sha in enumerate(IMAGES)]
    if args.mode == "ocr":
        asyncio.run(extract(shards, args.cache, args.backend, args.limit))
    elif args.baseline and not args.limit:
        print(json.dumps(evaluate(args, shards), indent=2))
    else:
        parser.error("compare requires --baseline and the full dataset")

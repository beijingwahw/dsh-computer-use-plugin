"""Run or replay a pinned balanced ClickWise sample against two release builds."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import struct
import subprocess

REV = "3944aa63007e126806c4b0c969fb10306c91356d"
HASH = {"calibration": "6171e6fa8a7a77137e29e2b6d0749cff02ff156b371fcec984d8de071a137425",
        "test": "16ae2024fe9237d61d3c641e2d31fc802894df0197b90c6e559a8a8264e80707"}
STATES = ("actionable", "blocked", "disabled", "missing")


def sha(b):
    return hashlib.sha256(b).hexdigest()


def select(root, split, count):
    if split == "replication":
        # Registered after inspecting the first test sample. Reserve new images,
        # even when the dataset reuses a screen with another instruction.
        seen = {r["image_sha256"] for r in select(root, "calibration", 24) + select(root, "test", 64)}
        source = "test"
    else:
        seen = set()
        source = split
    body = (root/"annotations"/(source+".jsonl")).read_bytes()
    if sha(body) != HASH[source]:
        raise ValueError("Expected ClickWise revision " + REV)
    rows = [json.loads(raw) for raw in body.splitlines()]
    groups = [sorted((r for r in rows if r["state"] == state and r["image_sha256"] not in seen),
                     key=lambda r: sha(("dsh-01/"+r["id"]).encode())) for state in STATES]
    if not 0 < count <= min(map(len, groups)):
        raise ValueError("Invalid sample count")
    return [group[i] for i in range(count) for group in groups]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    p.add_argument("previous", type=Path, help="previous dist")
    p.add_argument("current", type=Path, help="candidate dist")
    p.add_argument("--split", choices=(*HASH, "replication"), default="test")
    p.add_argument("--count", type=int, default=64, help="per state")
    p.add_argument("--pixels", action="store_true", help="Also replay the deterministic-only arm")
    p.add_argument("--replay", type=Path, help="offline replay and verification of a live log")
    args = p.parse_args()
    if not __debug__:
        raise RuntimeError("Assertions required")
    tasks = select(args.root, args.split, args.count)
    logs = [json.loads(l) for l in args.replay.read_bytes().splitlines()] if args.replay else None
    if logs is not None:
        assert len(logs) == len(tasks)
    command = ["node", str(Path(__file__).with_name("pointReview.mjs")), str(args.previous),
               str(args.current), "replay" if args.replay else "live"]
    if args.pixels:
        command.append("--pixels")
    with subprocess.Popen(command, text=True, encoding="utf-8", stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
        for i, r in enumerate(tasks):
            data = (args.root/r["image"]).read_bytes()
            assert sha(data) == r["image_sha256"] and data.startswith(b"\x89PNG")
            assert struct.unpack(">II", data[16:24]) == (r["width"], r["height"])
            inp = dict(image=base64.b64encode(data).decode(), target=r["instruction"])
            if logs is not None:
                inp["replay"] = logs[i]["trace"]
            print(json.dumps(inp), file=child.stdin, flush=True)
            row = dict(id=r["id"], **json.loads(child.stdout.readline()))
            if logs is None:
                print(json.dumps(row, separators=(",", ":")), flush=True)
            else:
                expected = {k: v for k, v in logs[i].items() if k != "ms"}
                if args.pixels and "pixels" not in expected:
                    # First sample predates pixel-only mode. Verify its counterfactual
                    # result against actual execution of the final release.
                    checked = expected["checked"]
                    expected["pixels"] = checked if checked in ("weak-contrast","dimmed-region") else expected["baseline"]
                assert row == expected, r["id"]
        child.stdin.close()
        assert child.wait(timeout=15) == 0
    if logs is not None:
        print("Verified", len(tasks), "paired replays")


if __name__ == "__main__":
    main()

"""Compare two packaged click guards on the remaining local Preflight-Bench dev pairs.

Use a new Python process per method. Reuse the original offline capture, mock
input endpoints and validation, keeping the earlier experiment reproducible.
"""
import argparse
import asyncio
import hashlib
import json
import sys
from pathlib import Path
from unittest.mock import patch

import clickIdentity as replay
from clickFrame import selected, read, digest

IDS = "cd6f51fe91245f70248845fa0641baeb689d2831ff6d0231a3b65cf2361f9264"
SCREENS = {
    "prior": replay.SCREENS["current"],
    "current": "93936681dea8ee2b7ffafc5a28a436be6402343fb5157c35934cf6283ef0c1ed",
}
GUARD = "7d7716b6688d418cacc7856f435ff504d7164d160c45927fac16119cb16c6777"
GENERATOR = "ea1f614ff3eaa49c972c6f0669a63ec2f895c8725c96cfda35cc186e1d8f4bc2"


def reserve(root):
    assert digest(root/"src/generator/make_full.py") == GENERATOR
    excluded = {s["pair_id"] for s in selected(root) + replay.cohort(root)}
    from generator.make_full import action_specs
    specs = sorted((s for s in action_specs() if s["pair_id"] not in excluded), key=lambda s: s["pair_id"])
    ids = [s["pair_id"] for s in specs]
    assert len(excluded) == 2865 and len(set(ids)) == len(ids) == 1743
    assert hashlib.sha256("".join(ids).encode()).hexdigest() == IDS
    return specs


def cases(root):
    for n, spec in enumerate(reserve(root)):
        key = spec["pair_id"]
        row = read(root/"records"/(key+".json"))
        for name in ("pair_id", "kind", "event", "split", "variant", "tier", "seed", "page_seed"):
            assert row[name] == spec[name]
        assert row["split"] == "dev" and row["plan_go_ok"] is True and row["page_errors"] == []
        truth = row["truth"][0]
        assert truth["offset"] == 0 and type(truth["go_ok"]) is bool
        assert row["settled"] is (not truth["go_ok"])
        x, y, w, h = row["planned_box"]
        assert row["click"] == [x+w/2, y+h/2] and 0 <= x < x+w <= 1280 and 0 <= y < y+h <= 800
        frames = []
        for phase in ("planned_a", "planned_b", "current_a", "current_b"):
            name = f"data/full/dev/frames/{key}_{phase}.png"
            assert Path(row["frames"][phase]).as_posix() == name
            frames.append(root/name)
        yield n, spec, row, frames


def summarize(items):
    report = replay.metrics(items)
    for key in ("kind", "event", "tier"):
        report[key] = {value: replay.metrics([r for r in items if r[key] == value])
                       for value in sorted({r[key] for r in items})}
    return report


def score(root, dest):
    logs = [replay.log(dest/(name+".jsonl")) for name in ("prior", "current", "reference")]
    joined = []
    repeated = 0
    disagreements = []
    for entry, prior, current, ref in zip(cases(root), *logs, strict=True):
        n, spec, row, files = entry
        key = spec["pair_id"]
        hashes = [digest(p) for p in files]
        assert ref["id"] == key and ref["images"] == hashes and ref["decision"] in ("go", "replan")
        result = dict(id=key, stale=not row["truth"][0]["go_ok"], tier=spec["tier"], kind=spec["kind"],
                      event=spec["event"], atomic=prior["atomic"],
                      reference="replan" if ref["decision"] == "replan" else None)
        repeated += int(prior["other"] is not None)
        for mode, run in (("prior", prior), ("current", current)):
            # Both packages implement all five outcomes of the previous experiment.
            reason = replay.verify_run(n, row, [hashes[0], hashes[3]], run, "current")
            result[mode] = reason
            if run["other"] and run["other"]["reason"] != reason:
                disagreements.append([key, mode])
        joined.append(result)
    report = summarize(joined)
    report.update(repeated=repeated, path_disagreements=disagreements)
    with (dest/"pairs.jsonl").open("x", encoding="utf8", newline="\n") as out:
        for item in joined:
            replay.output(out, item)
    with (dest/"results.json").open("x", encoding="utf8", newline="\n") as out:
        print(json.dumps(report, indent=2), file=out)
    print(replay.metrics(joined), repeated, len(disagreements))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["prior", "current", "reference", "score"])
    parser.add_argument("root", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("--package", type=Path)
    args = parser.parse_args()
    root, dest, mode = args.root.resolve(), args.dest.resolve(), args.mode
    dest.mkdir(exist_ok=True, parents=True)
    if mode == "score":
        score(root, dest)
        return
    out = dest/(mode+".jsonl")
    # Scope the new data source and package pins to the offline harness.
    with patch.object(replay, "cases", cases), patch.object(replay, "SCREENS", SCREENS):
        if mode == "reference":
            replay.reference(root, out)
            return
        if args.package is None:
            parser.error("--package required for both plugin runs")
        package = args.package.resolve()
        module = package/"python_service/dsh_physical/click_guard.py"
        if mode == "current":
            assert digest(module) == GUARD
        else:
            assert not module.exists()
        asyncio.run(replay.replay(root, mode, package, out))


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    main()

#!/usr/bin/env python3
"""Compare the trusted pre-refactor fixture with the current X11 harness on Linux.

Run from a disposable Linux container. The baseline tree contains the three
original test files, a package.json, and links to the same src, test/lib and
node_modules as the candidate. Both use the same Node loader and OCR model.
Use DSH_EVIDENCE_RUN to bind the comparison to an existing evidence run.
Verify with npm run verify:latency:evidence -- <output>.
"""
import argparse
import ctypes
import datetime
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
VERIFIER = ROOT / "scripts/verify_cleaner_latency_evidence.mjs"


def contract(old, report=None):
    env = os.environ.copy()
    env.pop("NODE_OPTIONS", None)
    return subprocess.check_output(
        ["node", str(VERIFIER), "--inputs" if report is None else "--finish", str(old)],
        env=env, input=None if report is None else json.dumps(report, allow_nan=False).encode(),
        timeout=60,
    )


def reap_group(pid):
    # As a subreaper, wait for the orphaned X server in this session only.
    until = time.monotonic() + 3
    while True:
        try:
            child, _ = os.waitpid(-pid, os.WNOHANG)
        except ChildProcessError:
            return
        if not child:
            if time.monotonic() >= until:
                # A surviving child is still bound to this group, never a
                # system-wide X server selected by name or display number.
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                raise RuntimeError("benchmark child did not exit")
            time.sleep(0.001)


def run(tree, baseline):
    command = ["node", "--test", "--test-reporter=spec", "--import", str(ROOT / "test/register.mjs"),
               "test/realMachine.bench.ts"]
    if baseline:
        # Never attach the legacy fixed-display harness to another X session.
        if Path("/tmp/.X77-lock").exists() or Path("/tmp/.X11-unix/X77").exists():
            raise RuntimeError("legacy display :77 is occupied")
        command = ["xvfb-run", "-n", "77", "-s", "-screen 0 800x600x24 -nolisten tcp -noreset"] + command
    env = dict(os.environ, DSH_REAL_X11="1", NO_COLOR="1")
    for key in ("DISPLAY", "XAUTHORITY", "NODE_OPTIONS", "FORCE_COLOR"):
        env.pop(key, None)
    start = time.monotonic_ns()
    with subprocess.Popen(command, cwd=tree, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          encoding="utf-8", start_new_session=True) as process:
        try:
            output, _ = process.communicate(timeout=120)
        except BaseException:
            # Only our private process group may be stopped on timeout or interruption.
            if process.returncode is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait(timeout=3)
            raise
        finally:
            reap_group(process.pid)
    wall = (time.monotonic_ns() - start) / 1e6
    rows = re.findall(r"(completed|failed) +executions=(\d+) +trapHits=(\d+) l3=(\d+)", output)
    summary = re.findall(r"^ℹ (tests|pass|fail|skipped|cancelled|todo) (\d+)$", output, re.M)
    # Exit status records transport success. The verifier alone scores the
    # counts, outcomes, timing vectors and integrity of the complete batch.
    result = dict(wallMs=wall, results=rows, status="PASS" if process.returncode == 0 else "FAIL",
                  exitCode=process.returncode, summary=summary)
    if not baseline:
        result["stages"] = [s for line in output.splitlines() if line.startswith("[real-x11] ")
                            for s in json.loads(line.split(" ", 1)[1])]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pairs", type=int, default=6)
    args = parser.parse_args()
    old = args.baseline.resolve()
    if sys.platform != "linux":
        parser.error("requires an isolated Linux X11 host")
    run_id = os.environ.get("DSH_EVIDENCE_RUN", "linux-cleaner-" + uuid.uuid4().hex)
    if not run_id.strip():
        parser.error("DSH_EVIDENCE_RUN may not be blank")
    if args.pairs < 2 or args.pairs % 2 or args.output.exists() or old == ROOT:
        parser.error("require an even number of pairs, a fresh output file and a separate baseline")
    for path in ["src", "test/lib", "node_modules"]:
        if not (old / path).samefile(ROOT / path):
            parser.error("expected shared " + path)
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0):  # Linux PR_SET_CHILD_SUBREAPER
        raise OSError("cannot enable child reaping")

    report = dict(schema=1, platform=sys.platform, runId=run_id, pairCount=args.pairs,
                  started=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  node=subprocess.check_output(["node", "--version"], text=True).strip(),
                  files=json.loads(contract(old)), pairs=[])
    for i in range(args.pairs):
        order = ["baseline", "candidate"] if i % 2 == 0 else ["candidate", "baseline"]
        pair = {"order": order}
        for arm in order:
            try:
                pair[arm] = run(old if arm == "baseline" else ROOT, arm == "baseline")
            except (OSError, ValueError, TypeError, RuntimeError, subprocess.TimeoutExpired) as error:
                pair[arm] = {"status": "FAIL", "error": type(error).__name__}
                break
        report["pairs"].append(pair)
        print(i + 1, {arm: pair[arm].get("wallMs", "FAIL") for arm in order if arm in pair}, flush=True)
        if any(pair.get(arm, {}).get("status") != "PASS" for arm in order):
            break
    # Re-read the reference and both input trees after timing. Publish the
    # exact JSON produced by Node, without a second floating-point conversion.
    try:
        encoded = contract(old, report)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        # Changes to the baseline, missing sources and scoring failures must
        # leave the raw observations available without claiming a speedup.
        report.update(status="FAIL", errors=["contract:" + type(error).__name__])
        encoded = (json.dumps(report, indent=2, allow_nan=False) + "\n").encode()
    report = json.loads(encoded)
    with args.output.open("xb") as stream:
        stream.write(encoded)
    if report["status"] != "PASS":
        raise SystemExit("Outcome mismatch; no latency claim. Inspect the saved pair results.")
    print(report["medianWallMs"], report["medianPairedReductionPct"])


if __name__ == "__main__":
    main()

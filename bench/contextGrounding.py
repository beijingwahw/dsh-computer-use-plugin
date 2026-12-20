"""OSWorld-G offline evaluation. Inputs use the official repository, including polygons and refusals."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess

COMMIT = "daa6bd8e0e629f0917ad2984df930bf0bd967540"
LABELS = {"OSWorld-G.json": "8d8f210461a16702b99410658b605708f963b70aa5fc03fca897b4bafd9e3962",
          "OSWorld-G_refined.json": "72f7877651dddd9287bbfe613bd41799629cadaa1c0c5bd0d7d4c10a6fd6d94b"}
IMAGES = "4b7b2f7078c27c9d49e3890e63daca57ed7d5e2321153f312b3598cd312ac61c"


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def load(data, name, images=True):
    path = data / name
    if digest(path) != LABELS[name]:
        raise ValueError("Unexpected labels")
    rows = json.loads(path.read_bytes())
    if images:
        h = hashlib.sha256()
        for filename in sorted({r['image_path'] for r in rows}):
            h.update(filename.encode() + b'\0' + bytes.fromhex(digest(data / "images" / filename)))
        if h.hexdigest() != IMAGES:
            raise ValueError("Unexpected screenshots")
    return rows


ARMS = ("single", "strict", "context")


def validate(row, i, size):
    if row["row"] != i or type(row["row"]) is not int:
        raise ValueError("Unexpected row order")
    first, second, third = (row[key] for key in ARMS)
    for value in (first, second, third):
        if isinstance(value, list):
            if len(value) != 2 or not all(type(v) is int and 0 <= v < bound
                                          for v, bound in zip(value, size, strict=True)):
                raise ValueError("Invalid pixel")
        elif value not in ("refused", "disagreement"):
            raise ValueError("Transport or model fault")
    if first == "disagreement" or (first == "refused" and second != first):
        raise ValueError("No first-view agreement check or override of refusal allowed")
    if isinstance(second, list) and second != first:
        raise ValueError("Strict decision moved the first proposal")
    if (second != "disagreement" and third != second) or (isinstance(third, list) and third != first):
        raise ValueError("Context decision bypassed verification")
    tag = None if not isinstance(third, list) else (
        "context-agreement" if second == "disagreement" else "two-views")
    expected = 1 if first == "refused" else 3 if second == "disagreement" else 2
    times = [*row["response_ms"], row["elapsed"]]
    if (type(row["calls"]) is not int or row["calls"] != expected or len(times) != expected + 1
            or tag != row["evidence"] or not all(type(n) is int and n >= 0 for n in times)
            or sorted(times) != times):
        raise ValueError("Invalid evidence or response timing")


def predict(data, name, dest):
    rows = load(data, name)
    inputs = [(i, r["instruction"], r["image_path"], r["image_size"]) for i, r in enumerate(rows)]
    paired_run(dest, {"commit": COMMIT, "labels": LABELS[name], "images": IMAGES}, inputs,
               lambda filename: (data / "images" / filename).read_bytes())


def paired_run(dest, manifest, inputs, read_image):
    """Checkpoint one verified record per instruction, irrespective of corpus."""
    header = {**manifest, "predictor": {f: digest(f) for f in [
        "src/vlm/pointGrounding.ts", "src/perceptualHash.ts", "bench/contextGrounding.mjs"]}}
    if not dest.exists():
        with dest.open("x", encoding="utf8", newline="\n") as f:
            print(json.dumps(header), file=f)
    saved = [json.loads(line) for line in dest.read_bytes().splitlines()]
    if not saved or saved[0] != header or len(saved) > len(inputs) + 1:
        raise ValueError("Different cohort or implementation")
    for j, record in enumerate(saved[1:]):
        validate(record, inputs[j][0], inputs[j][3])
    if len(saved) == len(inputs) + 1:
        return
    if not dest.read_bytes().endswith(b"\n"):
        raise ValueError("Truncated last checkpoint line")
    cmd = ["node", "--import", "./test/register.mjs", "bench/contextGrounding.mjs"]
    with dest.open("a", encoding="utf8", newline="\n") as f, subprocess.Popen(
            cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as agent:
        try:
            for j in range(len(saved) - 1, len(inputs)):
                i, instruction, filename, size = inputs[j]
                request = {"instruction": instruction, "image": base64.b64encode(read_image(filename)).decode("ascii")}
                agent.stdin.write((json.dumps(request) + "\n").encode())
                agent.stdin.flush()
                result = {"row": i, **json.loads(agent.stdout.readline())}
                validate(result, i, size)
                print(json.dumps(result, separators=(",", ":")), file=f, flush=True)
                if j % 50 == 0:
                    print(j + 1, "of", len(inputs), flush=True)
            agent.stdin.close()
            if agent.wait(timeout=30):
                raise RuntimeError("Failed inference subprocess")
        finally:
            if agent.poll() is None:
                agent.kill()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("--refined", action="store_true")
    a = parser.parse_args()
    predict(a.data, "OSWorld-G_refined.json" if a.refined else "OSWorld-G.json", a.dest)

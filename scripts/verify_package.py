"""Check actual npm tar members and bytes, without executing packaged code."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def require(test, message):
    if not test:
        raise ValueError(message)


def expected_files(compact_root=None):
    names = {"package.json", "README.md", "LICENSE", "dsh.plugin.json", "cordis.patch.yml",
             "knowledge/word-choices/NOTICE.txt", "knowledge/word-choices/en.tsv.gz",
             "python_service/pyproject.toml", "python_service/local_grounder.py", "dist/.manifest.json"}
    # Keep the verifier aligned with package.json's explicit README media set.
    # These files are shipped unchanged in both normal and compact archives.
    names.update(p.relative_to(ROOT).as_posix() for p in (ROOT / "docs/assets/readme").glob("*.webp"))
    names.update(p.relative_to(ROOT).as_posix() for p in (ROOT / "python_service/dsh_physical").rglob("*.py"))
    source = {p.relative_to(ROOT / "src").with_suffix(".js").as_posix() for p in (ROOT / "src").rglob("*.ts")
              if not p.name.endswith((".d.ts", ".tmp.ts"))}
    dist = (compact_root or ROOT) / "dist"
    manifest = json.loads((dist / ".manifest.json").read_bytes())
    paths = [entry["path"] for entry in manifest["files"]]
    require(len(paths) == len(set(paths)) == manifest["moduleCount"], "duplicate or missing modules")
    if compact_root is None:
        require(set(paths) == source, "dist contains stale files or lacks compiled sources")
    else:
        original = json.loads((ROOT / "dist/.manifest.json").read_bytes())
        expected_files()  # Check the original dist and its correspondence with the source tree.
        compact = manifest["compact"]
        require(original["contentDigest"] == compact["sourceDigest"], "unexpected input build")
        require(set(compact["groups"]) == set(paths), "unlisted chunk")
        members = [m for group in compact["groups"].values() for m in group["members"]]
        members.extend(compact["typeOnly"])
        require(set(members) == source and len(members) == len(source) == compact["sourceCount"],
                "unaccounted or duplicate input")
        require({"index.js", "tools/index.js", "doctorCli.js"} <= set(paths), "missing entry point")
        for p in paths:
            require(not Path(p).is_absolute() and "\\" not in p and ".." not in p.split("/")
                    and ":" not in p and p.endswith(".js"), "invalid chunk path")
    h = hashlib.sha256()
    for entry in manifest["files"]:
        path = "dist/" + entry["path"]
        raw = (dist / entry["path"]).read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        require(len(raw) == entry["bytes"] and digest == entry["sha256"], "manifest drift " + path)
        h.update((entry["path"] + ":" + digest + "\n").encode())
        names.add(path)
    require(h.hexdigest() == manifest["contentDigest"], "incorrect module digest")
    return names


def verify(archive, compact_root=None):
    expected = expected_files(compact_root)
    remaining = {
        "package/" + name: (compact_root if compact_root and name.startswith("dist/") else ROOT) / name
        for name in expected
    }
    count = len(remaining)
    package_manifest = None
    with tarfile.open(archive, "r:gz") as stream:
        for member in stream:
            require(member.isfile() and member.name in remaining, "unexpected or duplicate file " + member.name)
            path = remaining.pop(member.name)
            require(not path.is_symlink() and path.resolve().is_relative_to(ROOT), "invalid source path")
            payload = stream.extractfile(member).read()
            require(member.size == path.stat().st_size and payload == path.read_bytes(),
                    "archive content changed " + member.name)
            if member.name == "package/package.json":
                package_manifest = json.loads(payload)
    require(not remaining, "missing files " + str(sorted(remaining)))
    if "package.json" in expected:
        require(package_manifest is not None, "package.json missing from archive")
        require(package_manifest.get("dsh", {}).get("bundle", {}).get("patch") == "./cordis.patch.yml",
                "dsh.bundle.patch must point to cordis.patch.yml")
        require(package_manifest.get("engines", {}).get("dsh") == ">=0.3.0-rc.3 <0.4.0",
                "engines.dsh must declare Desktop-compatible range")
    return {"files": count, "bytes": archive.stat().st_size, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", nargs="?", type=Path, help="Existing npm .tgz to check against this checkout")
    parser.add_argument("--compact-root", type=Path, help="Staged project for a compact archive")
    args = parser.parse_args()
    if args.compact_root and not args.archive:
        parser.error("--compact-root requires an archive")
    if args.archive:
        print(json.dumps(verify(args.archive, args.compact_root)))
        return
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    require(npm, "npm unavailable")
    with tempfile.TemporaryDirectory(prefix="dsh-pack-") as destination:
        subprocess.run([npm, "pack", "--ignore-scripts", "--silent", "--pack-destination", destination],
                       cwd=ROOT, check=True)
        archive, = Path(destination).glob("*.tgz")
        print(json.dumps(verify(archive)))


if __name__ == "__main__":
    main()

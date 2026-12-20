"""Optional Windows UI-Venus server. Only the install command contacts public artifact hosts."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.request import Request, urlopen
from zipfile import ZipFile

REV = "42af01579dbcd9a2269b29db6e478e455d711509"
BASE = f"https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/{REV}/"
RELEASE = "b13170"
ARCHIVE = f"llama-{RELEASE}-bin-win-vulkan-x64.zip"
MODEL = "UI-Venus-1.5-2B-Q5_K_M.gguf"
PROJECTOR = "mmproj-F16.gguf"
PINS = {
    MODEL: (1471806880, "d0283498ece8d4c050181935c164dc526bff227c804f1ff1a11843a2457de540"),
    PROJECTOR: (819394976, "df84ad7622d75067c534bada9d84df826f8596069ab69e7ce96e9e41c96a2ecd"),
    ARCHIVE: (39002506, "36d580d667eb47390ed013b18ade965b630ee41553ea1065cae2b740c4d71d42"),
}


def digest(stream):
    sha = hashlib.sha256()
    while block := stream.read(1024 * 1024):
        sha.update(block)
    return sha.hexdigest()


def verify(path, pin):
    size, sha = pin
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Missing or unexpected file: {path}")
    with path.open("rb") as f:
        if digest(f) != sha:
            raise ValueError(f"SHA-256 mismatch: {path}")


def fetch(path, pin):
    url = (f"https://github.com/ggml-org/llama.cpp/releases/download/{RELEASE}/{ARCHIVE}"
           if path.name == ARCHIVE else BASE + path.name + "?download=true")
    partial = path.with_suffix(path.suffix + ".partial")
    if partial.is_symlink():
        raise ValueError("Unexpected download symlink")
    size, _ = pin
    chunk = 16 * 1024 * 1024
    while (start := partial.stat().st_size if partial.exists() else 0) < size:
        end = min(size, start + chunk) - 1
        for attempt in range(4):
            try:
                req = Request(url, headers={"Range": f"bytes={start}-{end}"})
                with urlopen(req, timeout=60) as response:
                    if not response.url.startswith("https://"):
                        raise ValueError("Expected HTTPS")
                    if response.status == 200 and start == 0:
                        # Some hosts ignore Range. Stream one bounded full response.
                        with partial.open("wb") as dst:
                            while data := response.read(1024 * 1024):
                                if dst.tell() + len(data) > size:
                                    raise ValueError("Oversized response")
                                dst.write(data)
                    else:
                        if (response.status != 206 or response.headers.get("Content-Range")
                                != f"bytes {start}-{end}/{size}"):
                            raise ValueError("Unexpected response range")
                        data = response.read(end - start + 2)
                        if len(data) != end - start + 1:
                            raise ValueError("Short response")
                        with partial.open("ab") as dst:
                            dst.write(data)
                break
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(2 ** attempt)
        if partial.stat().st_size <= start:
            raise ValueError("Empty download")
        print(f"{path.name} {partial.stat().st_size * 100 // size}%", flush=True)
    verify(partial, pin)
    partial.rename(path)


def prepare(root, install=False):
    if install:
        root.mkdir(parents=True, exist_ok=True)
    for name, pin in PINS.items():
        path = root / name
        if install and not path.exists():
            fetch(path, pin)
        verify(path, pin)
    runtime = root / RELEASE
    if runtime.is_symlink():
        raise ValueError("Unexpected runtime symlink")
    with ZipFile(root / ARCHIVE) as z:
        names = z.namelist()
        if "llama-server.exe" not in names or any(not re.fullmatch(r"[A-Za-z0-9_.-]+", n)
                                                   or n in (".", "..") for n in names):
            raise ValueError("Unexpected runtime layout")
        if install and not runtime.exists():
            runtime.mkdir()
            z.extractall(runtime)
        if {p.name for p in runtime.iterdir()} != set(names):
            raise ValueError("Runtime contents differ from archive")
        for name in names:
            dst = runtime / name
            with z.open(name) as origin:
                verify(dst, (z.getinfo(name).file_size, digest(origin)))
    return runtime / "llama-server.exe"


def serve(root, exe, port, device):
    key = os.environ.get("DSH_LOCAL_GROUNDING_KEY", "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{32,128}", key):
        raise ValueError("Set DSH_LOCAL_GROUNDING_KEY to a random 32–128 character token")
    if not 1024 <= port <= 65535 or not re.fullmatch(r"Vulkan[0-9]+", device):
        raise ValueError("Expected a nonprivileged port and a Vulkan device")
    env = {k: v for k, v in os.environ.items()
           if not k.upper().startswith(("LLAMA_", "GGML_", "DSH_"))}
    env["LLAMA_API_KEY"] = key
    print(f"localVisionApi = http://127.0.0.1:{port}/v1/chat/completions", flush=True)
    return subprocess.call([
        str(exe), "-m", MODEL, "--mmproj", PROJECTOR, "--host", "127.0.0.1", "--port", str(port),
        "-a", "dsh-ui-venus", "--offline", "--no-webui", "--no-slots", "--no-warmup",
        "--device", device, "--mmproj-device", device, "-ngl", "99", "-c", "4096", "-np", "1",
        "--image-min-tokens", "1024", "--image-max-tokens", "1280", "--reasoning", "off", "-fa", "auto",
    ], cwd=root, env=env)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["install", "check", "serve"])
    p.add_argument("--port", type=int, default=18941)
    p.add_argument("--device", default="Vulkan0")
    args = p.parse_args()
    if os.name != "nt":
        p.error("This pinned Vulkan runtime is Windows x64 only")
    root = Path(os.environ["LOCALAPPDATA"]) / "dsh-computer-use" / "grounding"
    exe = prepare(root, install=args.action == "install")
    print(f"Verified {MODEL}, {PROJECTOR} and {RELEASE}", flush=True)
    if args.action == "serve":
        return serve(root, exe, args.port, args.device)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

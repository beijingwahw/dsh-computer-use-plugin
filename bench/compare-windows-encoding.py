"""Paired memory-only experiment on independent primary desktop captures."""
import io
import json
import os
from pathlib import Path
import sys
from time import perf_counter

from PIL import Image, ImageGrab

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python_service"))
from dsh_physical.screen import _encode_png, _encode_png_pillow  # noqa: E402


def measure():
    if sys.platform != "win32":
        raise RuntimeError("Windows desktop required")
    rows = []
    for i in range(-2, 12):
        image = ImageGrab.grab()
        if image.width > 1600:
            image = image.resize((1600, max(1, int(image.height * 1600 / image.width))), Image.LANCZOS)
        if image.mode != "RGB":
            raise RuntimeError("expected RGB primary desktop")
        arms = [("pillow", _encode_png_pillow), ("candidate", _encode_png)]
        row = {"size": list(image.size)}
        for name, encode in (reversed(arms) if i % 2 else arms):
            start = perf_counter()
            payload = encode(image)
            row[name] = {"ms": round(1000 * (perf_counter() - start), 3), "bytes": len(payload)}
            with Image.open(io.BytesIO(payload)) as decoded:
                if decoded.mode != image.mode or decoded.size != image.size or decoded.tobytes() != image.tobytes():
                    raise ValueError("lossless equivalence check failed")
        if i >= 0:
            rows.append(row)
    return {"runId": os.environ["DSH_EVIDENCE_RUN"], "scope": "alternating matched desktop RGB encode only",
            "warmupPairs": 2, "pixelEquality": True, "samples": rows}


def fixture():
    """A real, temporary, non-interactive test surface. No keyboard events."""
    import ctypes
    import queue
    import threading
    import tkinter as tk
    root = tk.Tk()
    root.title("DSH desktop observation test")
    root.attributes("-fullscreen", True)
    root.attributes("-topmost", True)
    root.configure(background="#143760")
    root.bind("<Escape>", lambda _: root.destroy())
    root.after(25000, root.destroy)
    pending = queue.Queue()

    def listen():
        for command in sys.stdin:
            pending.put(command.strip())
        pending.put("stop")

    def paint():
        try:
            color = pending.get_nowait()
        except queue.Empty:
            root.after(4, paint)
            return
        if color not in ("blue", "amber"):
            root.destroy()
            return
        root.configure(background="#143760" if color == "blue" else "#e18738")
        root.update_idletasks()
        # The window may have just been mapped. A toolkit paint request does
        # not prove desktop composition. Require visible color before sampling.
        expected = (20, 55, 96) if color == "blue" else (225, 135, 56)
        deadline = perf_counter() + 2
        while perf_counter() < deadline:
            root.update()
            ctypes.windll.dwmapi.DwmFlush()
            point = (root.winfo_screenwidth() // 2, root.winfo_screenheight() // 2)
            pixel = ImageGrab.grab(bbox=(*point, point[0] + 1, point[1] + 1)).getpixel((0, 0))
            if pixel == expected:
                break
        else:
            raise RuntimeError("test surface has not reached its intended color")
        print(color, flush=True)
        root.after(4, paint)

    threading.Thread(target=listen, daemon=True).start()
    root.after(5, paint)
    root.mainloop()


if __name__ == "__main__" and sys.argv[1] == "--fixture":
    fixture()
elif __name__ == "__main__":
    out = Path(sys.argv[1])
    out.parent.mkdir(parents=True, exist_ok=True)
    result = measure()
    with out.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2)

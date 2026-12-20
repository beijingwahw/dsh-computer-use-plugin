"""Read a private Win32 desktop and operate only an offline headless MiniWoB++ form."""
import argparse
import asyncio
import ctypes as ct
from ctypes import wintypes as w
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time
from threading import Thread, Event
import uuid

from dsh_physical.ui_tree import L1TreeBackend
from dsh_physical.window import _window_geometry_win32, _window_pid_win32
from miniWobPilot import BrowserAX, receive, send
from playwright.sync_api import sync_playwright


class NativeSource:
    """Private Win32 desktop. Never switched to, no global input or clipboard."""
    def __enter__(self):
        self.ready = Event()
        self.worker = Thread(target=self.run, daemon=True)
        self.worker.start()
        assert self.ready.wait(5) and self.hwnd and all(self.boxes)
        return self

    def run(self):
        u = self.u = ct.WinDLL("user32", use_last_error=True)
        u.CreateDesktopW.restype = w.HANDLE
        u.SetThreadDesktop.argtypes = [w.HANDLE]
        u.CloseDesktop.argtypes = [w.HANDLE]
        self.desktop = u.CreateDesktopW("test-" + uuid.uuid4().hex, None, None, 0, 0x1ff, None)
        assert self.desktop and u.SetThreadDesktop(self.desktop)
        create = u.CreateWindowExW
        create.restype = w.HWND
        create.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, ct.c_int, ct.c_int, ct.c_int, ct.c_int,
                           w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID]
        u.SendMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        self.hwnd = create(0, "#32770", "Preferences", 0x00cf0000, 8, 8, 280, 240, None, None, None, None)
        self.boxes = [create(0, "Button", f"Option {i+1}", 0x50000003,
                             10, 8 + i*31, 200, 26, self.hwnd, None, None, None) for i in range(6)]
        u.ShowWindow(w.HWND(self.hwnd), 4)
        self.ready.set()
        msg = w.MSG()
        while u.GetMessageW(ct.byref(msg), None, 0, 0) > 0:
            if msg.message == 0x8005:
                break
            u.DispatchMessageW(ct.byref(msg))
        u.DestroyWindow(w.HWND(self.hwnd))

    def preset(self, states):
        for handle, bit in zip(self.boxes, states):
            self.u.SendMessageW(handle, 0x00f1, int(bit), 0)

    def read(self):
        return [bool(self.u.SendMessageW(handle, 0x00f0, 0, 0)) for handle in self.boxes]

    def __exit__(self, *_):
        self.u.PostMessageW(self.hwnd, 0x8005, 0, 0)
        self.worker.join(3)
        assert not self.worker.is_alive()
        self.u.CloseDesktop(self.desktop)


def episode(agent, source, pool, page, ax, task, seed, condition):
    page.mouse.move(0, 0)
    page.goto(task.as_uri())
    page.evaluate("n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }", seed)
    page.wait_for_function("WOB_TASK_READY === true")
    question = page.evaluate("core.getUtterance()")
    match = re.fullmatch(r"Select (nothing|[a-zA-Z0-9]+(?:, [a-zA-Z0-9]+)*) and click Submit\.", question)
    assert match
    required = [] if match[1] == "nothing" else match[1].split(", ")
    boxes = page.locator("#area input[type=checkbox]")
    labels = boxes.evaluate_all("els => els.map(e => e.labels[0].innerText.trim())")
    n = len(labels)
    assert 2 <= n <= 6 and len(set(labels)) == n and set(required) <= set(labels)
    assert all(re.fullmatch("[A-Za-z0-9]+", s) for s in labels)
    reference = [s in required for s in labels]
    wanted = [x != (condition == "inverse") for x in reference]
    drift = condition in ("drift", "snapshot")
    initial = [not x for x in wanted] if drift else [bool((i+seed) % 2) for i in range(n)]
    if condition in ("matched", "one-step", "probe-drift", "single-edit", "source-drift", "target-drift"):
        initial = wanted[:]
    if condition in ("single-edit", "source-drift", "target-drift"):
        initial[0] = not wanted[0]
    boxes.evaluate_all("(els, bits) => els.forEach((e,i) => { e.checked = bits[i] })", initial)
    page.evaluate("""() => {
      window.changes = [];
      document.addEventListener('change', e => changes.push(e.target.id));
    }""")
    source.preset(wanted)
    assert source.read()[:n] == wanted
    identity = f"win32:{source.hwnd}"
    goal = " and ".join(f'Copy checkbox "Option {i+1}" to "{s}"' for i, s in enumerate(labels))
    l1 = L1TreeBackend("auto")

    def frame():
        return page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")

    # Native checkbox paint can continue after the checked value changes.
    # Wait for consecutive identical screenshots, then hash the first frame
    # actually delivered to the release agent as a separate pairing check.
    page.wait_for_timeout(220)
    previous = frame()
    for _ in range(8):
        page.wait_for_timeout(170)
        shot = frame()
        if shot == previous:
            break
        previous = shot
    else:
        raise RuntimeError("Unstable fixture before dispatch")
    digest = hashlib.sha256(shot).hexdigest()
    first_capture = None
    clicks, calls, roots = [], Counter(), set()
    started = time.perf_counter()
    data = {"goal": goal, "sourceWindowId": identity, "snapshot": condition == "snapshot"}
    if condition in ("one-step", "single-edit"):
        data["limit"] = 1
    send(agent, data)
    for _ in range(900):
        req = receive(agent)
        method = req["method"]
        calls[method] += 1
        if method == "result":
            break
        if method == "capture":
            shot = frame()
            if first_capture is None:
                first_capture = hashlib.sha256(shot).hexdigest()
            answer = base64.b64encode(shot).decode()
        elif method == "sourceIdentity":
            answer = dict(window_id=identity, title="Preferences", process_id=_window_pid_win32(source.hwnd),
                          **_window_geometry_win32(source.hwnd))
        elif method == "source":
            assert req["windowId"] == identity
            nodes, fault = pool.submit(asyncio.run, l1.extract(None, (320, 320), deep=True, window_id=identity)).result()
            assert not fault and nodes, fault
            roots.add(nodes[0].role)
            answer = dict(elements=[e.to_dict() for e in nodes], fault=None, l3_invoked=False,
                          captured_at=int(time.time()*1000), funnel_depth="L1")
        elif method == "tree":
            answer = ax.tree()
        elif method == "hit":
            answer = ax.hit(req["nx"], req["ny"])
            if condition == "probe-drift" and calls["hit"] == n + 2:
                source.preset([wanted[0], not wanted[1]])
        elif method == "click":
            assert not page.evaluate("WOB_DONE_GLOBAL || scrollX || scrollY") and len(clicks) < n
            x, y = req["x"], req["y"]
            assert all(type(v) is int and 0 <= v < 320 for v in [x, y])
            clicks.append([x, y])
            page.mouse.click(x/2, 50+y/2)
            if len(clicks) == 1 and condition == "target-drift":
                boxes.nth(1).evaluate("e => { e.checked = !e.checked; e.dispatchEvent(new Event('change', {bubbles:true})) }")
            if len(clicks) == 1 and (drift or condition == "source-drift"):
                source.preset([wanted[0], not wanted[1]])
            answer = True
        else:
            raise ValueError(method)
        send(agent, answer)
    else:
        raise RuntimeError("RPC limit")
    elapsed = round((time.perf_counter() - started) * 1000)
    final = boxes.evaluate_all("els => els.map(e => e.checked)")
    actual = source.read()[:n]
    changes, done = page.evaluate("[changes, WOB_DONE_GLOBAL]")
    reward = None
    if condition == "original" and not done:
        # Evaluator only. The agent never sees the instruction, answer or Submit event.
        page.locator("#subbtn").click()
        assert page.evaluate("WOB_DONE_GLOBAL")
        reward = page.evaluate("WOB_RAW_REWARD_GLOBAL")
    return dict(seed=seed, condition=condition, goal=goal, frame=digest, first_capture=first_capture, roots=sorted(roots),
                reference=reference, wanted=wanted, initial=initial, actual=actual, final=final, changes=changes,
                clicks=clicks, calls=calls, result=req, elapsed_ms=elapsed, done_before_grading=done, reward=reward)


def run(task, release, start, count):
    if not __debug__:
        raise RuntimeError("Checks must be enabled for this fixture")
    cmd = ["node", str(Path(__file__).with_name("nativeTransferHost.mjs")), str(release)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") as agent:
        try:
            assert receive(agent) == {"ready": True}
            with NativeSource() as source, ThreadPoolExecutor(1) as pool, sync_playwright() as pw:
                # GPU rounded corners can vary by a few pixels even on a fully static button.
                browser = pw.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu"])
                context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
                page = context.new_page()
                ax = BrowserAX(page, True)
                for seed in range(start, start + count):
                    for condition in ("original", "inverse", "matched", "drift", "snapshot"):
                        print(json.dumps(episode(agent, source, pool, page, ax, task, seed, condition)), flush=True)
                browser.close()
        finally:
            agent.stdin.close()
            if agent.wait(timeout=8) != 0:
                raise RuntimeError("Agent exited unexpectedly")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", type=Path)
    parser.add_argument("release", type=Path)
    parser.add_argument("start", type=int)
    parser.add_argument("count", type=int)
    args = parser.parse_args()
    run(args.task.resolve(), args.release, args.start, args.count)

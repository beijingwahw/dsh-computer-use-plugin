"""Offline field-entry evaluation. No OS input, network, or user profile."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
from playwright.sync_api import sync_playwright
from miniWobPilot import BrowserAX, send, receive


PUBLIC = ("enter-text", "enter-text-dynamic", "enter-text-2")


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else value.encode()).hexdigest()


def edits(ax):
    """The browser accessibility provider emulates the guarded Edit service."""
    out = []
    for node in ax.session.send("Accessibility.getFullAXTree")["nodes"]:
        desc = ax.describe(node)
        if not desc or desc[0][0] != "input":
            continue
        _, label, enabled = desc
        ident = node["backendDOMNodeId"]
        quad = ax.session.send("DOM.getBoxModel", {"backendNodeId": ident})["model"]["border"]
        xs, ys = quad[::2], quad[1::2]
        box = [round(2*min(xs)), round(2*(min(ys)-50)), round(2*max(xs)), round(2*(max(ys)-50))]
        props = {p["name"]: p["value"]["value"] for p in node.get("properties", [])}
        out.append(dict(box=box, label=label, value=node.get("value", {}).get("value", ""),
                        focused=props.get("focused", False), enabled=enabled and not props.get("readonly"),
                        token=digest(json.dumps([ident, label, box]))))
    return out


def inspect(ax, fields):
    current = edits(ax)
    rows = []
    for field in fields:
        match = [r for r in current if r["enabled"] and r["label"] == field["label"] and r["box"] == field["box"]]
        if len(match) != 1:
            return {"available": False}
        row = match[0]
        l, t, r, b = row["box"]
        hit = ax.hit((l+r)/640, (t+b)/640)
        if hit.get("controlType") != "Edit" or hit.get("name") != row["label"] or not hit.get("enabled"):
            return {"available": False}
        state = "empty" if not row["value"] else "matched" if row["value"] == field["expected"] else "other"
        rows.append(dict(token=row["token"], state=state, focused=row["focused"]))
    return {"available": True, "fields": rows}


def capture(page):
    return page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")


def dispatch(page, ax, agent, goal, case, disabled):
    send(agent, dict(goal=goal, preview=case == "preview", deny=case == "denied", disabled=disabled,
                     grant=case in PUBLIC or case == "drift-submit", tamper=case == "drift-submit"))
    clicks, writes, inspections = 0, 0, 0
    for _ in range(500):
        req = receive(agent)
        op = req["method"]
        if op == "result":
            req.pop("method")
            return dict(**req, clicks=clicks, writes=writes, inspections=inspections)
        if op == "tree":
            response = ax.tree()
        elif op == "hit":
            response = ax.hit(req["nx"], req["ny"])
            if response.get("controlType") == "Edit":
                response["classification"] = "text"
        elif op == "capture":
            response = base64.b64encode(capture(page)).decode()
        elif op == "inspect":
            inspections += 1
            response = inspect(ax, req["fields"])
        elif op == "focus":
            focused = [r for r in edits(ax) if r["focused"]]
            response = {"available": False}
            if focused:
                l, t, r, b = focused[0]["box"]
                response = dict(available=True, control_type="EditControl",
                                rect=dict(x=l/320, y=t/320, width=(r-l)/320, height=(b-t)/320))
        elif op == "drift":
            page.locator("input").first.evaluate("e => e.value = 'modified'")
            response = True
        elif op == "click":
            x, y = req["x"], req["y"]
            assert 0 <= x < 320 and 0 <= y < 320
            page.mouse.click(x/2, 50 + y/2)
            clicks += 1
            if case == "focus":
                page.locator("input").nth(1).focus()
            if case == "replace":
                page.locator("input").first.evaluate("e => {const c=e.cloneNode(); e.replaceWith(c); c.focus()}")
            response = True
        elif op == "type":
            focused = [r for r in edits(ax) if r["focused"] and r["token"] == req["token"]]
            assert len(focused) == 1 and focused[0]["enabled"] and not focused[0]["value"]
            page.keyboard.insert_text(req["text"])
            writes += 1
            after = next(r for r in edits(ax) if r["token"] == req["token"])
            response = dict(typed_chars=len(req["text"]), value_match=dict(
                available=case != "receipt", matched=after["value"] == req["text"] and after["focused"]))
            if case == "revert" and writes == 2:
                page.locator("input").first.evaluate("e => e.value = ''")
        else:
            raise RuntimeError("Unexpected adapter call")
        send(agent, response)
    raise RuntimeError("Exceeded adapter call budget")


def trial(page, ax, agent, root, seed, case, disabled=False):
    page.mouse.move(0, 0)
    public = case in PUBLIC or case in ("denied-submit", "drift-submit")
    if public:
        task = case if case in PUBLIC else "enter-text"
        page.goto((root / (task + ".html")).as_uri())
        page.evaluate("n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }", seed)
        page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
        instruction = page.evaluate("core.getUtterance()")
        if task == "enter-text-2":
            match = re.fullmatch(r'Type "([^"]+)" in all (upper|lower) case letters in the text input and press Submit\.', instruction)
            if not match:
                raise ValueError("Unexpected case instruction")
            expected = [match[1].upper() if match[2] == "upper" else match[1].lower()]
        else:
            match = re.fullmatch(r'Enter "([^"]+)" into the text field and press Submit\.', instruction)
            if not match:
                raise ValueError("Unexpected literal instruction")
            expected = [match[1]]
        goal = instruction
    else:
        page.goto("about:blank")
        labels = ["城市", "团队", "备注"] if seed % 2 else ["City", "Team", "Notes"]
        if case == "duplicate":
            labels[2] = labels[0]
        page.set_content('<style>body{margin:0;padding-top:52px}input{display:block;width:112px;'
                         'height:21px;margin-bottom:9px}</style>' + "".join(
                             f'<input aria-label="{label}" style="margin-left:{(seed*7+i*11)%30}px">'
                             for i, label in enumerate(labels)))
        goal = 'Fill "City" with "Vesper217" and fill "Team" with "Beryl904"'
        expected = ["Vesper217", "Beryl904", ""]
        if seed % 2:
            goal = "在「城市」中输入「杭州西湖」，在「团队」中填写「北方工程部」"
            expected = ["杭州西湖", "北方工程部", ""]
        if case in ("matched", "partial"):
            page.locator("input").first.fill(expected[0])
        if case == "matched":
            page.locator("input").nth(1).fill(expected[1])
        if case == "conflict":
            page.locator("input").nth(1).fill("user data")
        if case == "readonly":
            page.locator("input").nth(1).evaluate("e => e.readOnly = true")
        page.locator("input").nth(2).focus()
    page.evaluate("""() => {window.audit=[]; document.addEventListener('input',e =>
        audit.push([...document.querySelectorAll('input')].indexOf(e.target)),true)}""")
    values = "()=>[...document.querySelectorAll('input')].map(e=>e.value)"
    before = page.evaluate(values)
    frame = digest(capture(page))
    started = time.perf_counter()
    outcome = dispatch(page, ax, agent, goal, case, disabled)
    outcome["elapsed_ms"] = round((time.perf_counter()-started)*1000, 2)
    actual = page.evaluate(values)
    events = page.evaluate("window.audit")
    row = dict(seed=seed, case=case, disabled=disabled, frame=frame, instruction=digest(goal),
               exact=actual == expected, unchanged=before == actual, events=events, **outcome)
    if public:
        row["done"], row["raw_reward"] = page.evaluate("[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]")
    return row


def main():
    if not __debug__:
        raise RuntimeError("Requires assertions enabled")
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("dist", type=Path)
    parser.add_argument("--start", type=int, default=5100)
    parser.add_argument("--count", type=int, default=1)
    parser.add_argument("--forms", type=int, default=1)
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()
    cmd = ["node", str(Path(__file__).with_name("nativeTextHost.mjs")), str(args.dist.resolve())]
    env = dict(os.environ, DSH_FORCE_LEGACY_SYSTEM="1")
    with subprocess.Popen(cmd + (["--debug"] if args.debug else []), stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True, encoding="utf8", env=env) as agent:
        try:
            assert receive(agent) == {"ready": True}
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True)
                context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
                page = context.new_page()
                ax = BrowserAX(page)
                cases = ["denied-submit", "drift-submit", "fresh", "partial", "matched", "preview", "conflict", "readonly", "duplicate",
                         "focus", "replace", "denied", "receipt", "revert"]
                for case in [*PUBLIC, *cases]:
                    for i in range(args.count if case in PUBLIC else args.forms):
                        paired = case in PUBLIC or case in ("fresh", "partial", "matched")
                        for disabled in ([i % 2 == 0, i % 2 == 1] if paired else [False]):
                            row = trial(page, ax, agent, args.root.resolve(), args.start+i, case, disabled)
                            print(json.dumps(row), flush=True)
                browser.close()
        finally:
            agent.stdin.close()
            agent.wait(timeout=12)


if __name__ == "__main__":
    main()

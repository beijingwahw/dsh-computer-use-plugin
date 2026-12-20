"""Run autonomous_run with a browser-backed control tree, hit-test and pointer adapter."""
import argparse
import base64
from collections import Counter
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import time
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from miniWobAbsence import observe


def send(agent, obj):
    print(json.dumps(obj), file=agent.stdin, flush=True)


def receive(agent):
    line = agent.stdout.readline()
    if not line:
        raise RuntimeError("Agent terminated")
    return json.loads(line)


def tree(page):
    # Deliberately omit IDs, onclick handlers, task state and reward.
    elements = page.locator("#area button, #area input[type=checkbox]").evaluate_all("""buttons => buttons
        .filter(b => !b.disabled && b.getClientRects().length).map(b => {
            const r = b.getBoundingClientRect();
            const box = b.type === 'checkbox';
            return {source: 'uia', role: box ? 'checkbox' : 'button',
              label: (box ? b.labels[0] : b).innerText.trim(), confidence: 0.98,
              bbox: {x0: 2*r.left, x1: 2*r.right, y0: 2*(r.top-50), y1: 2*(r.bottom-50)}};
        })""")
    return {"windowRect": {"x0": 0, "y0": 0, "x1": 320, "y1": 320}, "elements": elements}


def probe(page, nx, ny):
    return page.evaluate("""([x, y]) => {
        const b = document.elementFromPoint(x*160, 50 + y*160)?.closest('button,input[type=checkbox]');
        const box = b?.type === 'checkbox';
        return b ? {available:true, enabled:!b.disabled, classification:'control',
                    controlType:box ? 'CheckBox' : 'Button', name:(box ? b.labels[0] : b).innerText.trim()}
                 : {available:true, classification:'unknown',controlType:null};
    }""", [nx, ny])


class BrowserAX:
    """Independent Edge accessibility adapter on a private, offline test page."""
    roles = {"button": ("button", "Button"), "checkbox": ("checkbox", "CheckBox"), "radio": ("radio", "RadioButton"),
             "tab": ("tab", "TabItem"), "textbox": ("input", "Edit"), "link": ("link", "Hyperlink")}

    def __init__(self, page, with_state=False, identity=False):
        self.identity = identity
        self.with_state = with_state
        self.session = page.context.new_cdp_session(page)
        self.session.send("Accessibility.enable")

    @staticmethod
    def describe(node):
        role = node.get("role", {}).get("value")
        if node.get("ignored") or role not in BrowserAX.roles:
            return None
        disabled = any(p.get("name") == "disabled" and p["value"]["value"] for p in node.get("properties", []))
        return BrowserAX.roles[role], node.get("name", {}).get("value", "").strip(), not disabled

    def tree(self):
        result = {"elements": [], "disabledControls": [], "windowRect": {"x0": 0, "y0": 0, "x1": 320, "y1": 320}}
        for node in self.session.send("Accessibility.getFullAXTree")["nodes"]:
            info = self.describe(node)
            if not info:
                continue
            (role, _), label, enabled = info
            model = self.session.send("DOM.getBoxModel", {"backendNodeId": node["backendDOMNodeId"]})["model"]
            xs, ys = model["border"][::2], model["border"][1::2]
            if max(xs) <= 0 or max(ys) <= 50 or min(xs) >= 160 or min(ys) >= 210:
                continue
            bbox = {"x0": 2 * min(xs), "x1": 2 * max(xs), "y0": 2 * (min(ys) - 50), "y1": 2 * (max(ys) - 50)}
            item = {"source": "uia", "role": role, "label": label, "confidence": 0.98, "bbox": bbox}
            if self.identity:
                item["controlToken"] = self.token(node)
            if self.with_state and role == "tab":
                selected = next((p["value"]["value"] for p in node.get("properties", []) if p.get("name") == "selected"), None)
                if type(selected) is bool:
                    item["selected"] = selected
            if self.with_state and role in ("checkbox", "radio"):
                value = next((p["value"]["value"] for p in node.get("properties", []) if p.get("name") == "checked"), None)
                if value in ("true", "false"):
                    item["checked"] = value == "true"
            result["elements" if enabled else "disabledControls"].append(item)
        return result

    @staticmethod
    def token(node):
        return hashlib.sha256(str(node["backendDOMNodeId"]).encode()).hexdigest()

    def hit(self, nx, ny):
        hit = self.session.send("DOM.getNodeForLocation", {"x": int(nx * 160), "y": 50 + int(ny * 160)})
        nodes = self.session.send("Accessibility.getPartialAXTree", {"backendNodeId": hit["backendNodeId"]})["nodes"]
        if self.identity and nodes:
            current = nodes[0]
            for _ in range(4):
                if self.describe(current):
                    break
                parent = next((n for n in nodes if n["nodeId"] == current.get("parentId")), None)
                if not parent:
                    break
                current = parent
            info = self.describe(current)
        else:
            info = self.describe(nodes[0]) if nodes else None
        if not info:
            return {"available": True, "classification": "unknown", "controlType": None}
        (_, role), name, enabled = info
        return {"available": True, "classification": "control", "controlType": role, "name": name, "enabled": enabled,
                **({"controlToken": self.token(current)} if self.identity else {})}


def trial(page, agent, root, case, donor, kind, ax=None):
    page.mouse.move(0, 0)
    current = observe(page, root, "click-button", case["seed"])
    if current["frame_sha256"] != case["frame_sha256"] or current["instruction"] != case["instruction"]:
        raise RuntimeError("Trial did not reproduce the planned public input")
    if kind == "missing" and donor["name"] in current["visible"]:
        raise ValueError("Negative condition is ambiguous")
    instruction = donor["instruction"]
    points, calls, result = dispatch(page, agent, instruction, 1, ax)
    point = points[0] if points else None
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    return {"seed": case["seed"], "kind": kind, "donor": donor["seed"],
            "frame_sha256": case["frame_sha256"], "instruction_sha256": hashlib.sha256(instruction.encode()).hexdigest(),
            "point": point, "done": done, "raw_reward": reward, "calls": calls,
            "phase": result.get("phase"), "status": result.get("status"),
            "success": kind == "present" and point is not None and done and reward == 1,
            "false_click": kind == "missing" and point is not None}


def dispatch(page, agent, instruction, limit, ax=None, queued=None, verify=None):
    send(agent, {"instruction": instruction})
    calls, points = Counter(), []
    for _ in range(max(60, 32 + limit * 28)):
        req = receive(agent)
        method = req["method"]
        calls[method] += 1
        if method == "result":
            break
        if page.evaluate("scrollX || scrollY"):
            raise ValueError("Action viewport shifted")
        if method == "capture":
            shot = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
            send(agent, base64.b64encode(shot).decode())
        elif method == "tree":
            send(agent, ax.tree() if ax else tree(page))
        elif method == "hit":
            send(agent, ax.hit(req["nx"], req["ny"]) if ax else probe(page, req["nx"], req["ny"]))
        elif method == "queued" and queued:
            send(agent, queued(req))
        elif method == "click":
            if verify and not verify(req):
                send(agent, False)
                continue
            if len(points) >= limit or page.evaluate("WOB_DONE_GLOBAL"):
                send(agent, False)
                continue
            x, y = req["x"], req["y"]
            if not all(type(v) is int and 0 <= v < 320 for v in [x, y]):
                raise ValueError("Out-of-viewport click")
            points.append([x, y])
            page.mouse.click(x / 2, 50 + y / 2)
            send(agent, True)
        else:
            raise ValueError("Unexpected browser RPC")
    else:
        raise RuntimeError("RPC budget exhausted")
    return points, calls, req


def sequence(page, agent, root, seed, ax=None):
    page.mouse.move(0, 0)
    page.goto((root / "click-button-sequence.html").as_uri())
    page.evaluate("""n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }""", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    instruction = page.evaluate("core.getUtterance()")
    if not re.fullmatch(r'Click button (\w+), then click button (\w+)\.', instruction, re.I):
        raise ValueError("Expected two explicit button names")
    shot = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
    points, calls, result = dispatch(page, agent, instruction, 2, ax)
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    return {"task": "click-button-sequence", "seed": seed, "points": points, "calls": calls,
            "frame_sha256": hashlib.sha256(shot).hexdigest(), "instruction_sha256": hashlib.sha256(instruction.encode()).hexdigest(),
            "phase": result.get("phase"), "status": result.get("status"),
            "done": done, "raw_reward": reward, "success": len(points) == 2 and done and reward == 1}


def checkboxes(page, agent, root, seed, grant, ax=None, preset=False, state_goals=False):
    page.mouse.move(0, 0)
    page.goto((root / "click-checkboxes-large.html").as_uri())
    page.evaluate("""n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }""", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    instruction = page.evaluate("core.getUtterance()")
    match = re.fullmatch(r"Select ([A-Za-z0-9]+(?:, [A-Za-z0-9]+){4,11}) and click Submit\.", instruction)
    if not match:
        raise ValueError("Unexpected checkbox instruction")
    names = match[1].split(", ")
    if len(set(names)) != len(names):
        raise ValueError("Ambiguous labels")
    # A controlled intervention before the run, independent of the instruction.
    # Do not pass this DOM audit, the seed, or the correct mask to the policy.
    if preset:
        page.locator("#area input[type=checkbox]").evaluate_all(
            "(boxes, n) => boxes.forEach((b, i) => { b.checked = (i + n) % 2 === 0; })", seed)
    fields = page.locator("#area input[type=checkbox]").evaluate_all(
        "els => els.map(b => [b.labels[0].innerText.trim(), b.checked])")
    if len(set(x[0] for x in fields)) != len(fields) or not set(names).issubset(x[0] for x in fields):
        raise ValueError("Unrecognized form")
    initial = {name for name, checked in fields if checked}
    ideal = len(initial.symmetric_difference(names))
    shot = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
    if state_goals or preset:
        # Let the browser finish painting native checkmarks before hashing.
        # Do not compare arms captured on different transition frames.
        for _ in range(6):
            page.wait_for_timeout(150)
            again = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
            if again == shot:
                break
            shot = again
        else:
            raise RuntimeError("Unstable checkbox frame")
        if page.evaluate("WOB_DONE_GLOBAL || scrollX || scrollY"):
            raise RuntimeError("Checkbox episode expired before first action")
    start = time.perf_counter()
    points, calls, result = dispatch(page, agent, instruction, (len(fields) if state_goals else len(names)) + 1, ax)
    elapsed = time.perf_counter() - start
    # Score only after the agent stops. Only the AX adapter exposes current toggle states.
    selected = page.locator("#area input:checked").evaluate_all("els => els.map(b => b.labels[0].innerText.trim())")
    done, reward = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]")
    extra = {}
    if preset or state_goals:
        extra = {"preset": preset, "state_goals": state_goals, "fields": len(fields),
                 "initial": len(initial), "initial_matches": len(initial.intersection(names)), "minimal_toggles": ideal}
    return {"task": "click-checkboxes-large", "seed": seed, "fixture_submit": grant, **extra,
            "frame_sha256": hashlib.sha256(shot).hexdigest(), "instruction_sha256": hashlib.sha256(instruction.encode()).hexdigest(),
            "requested": len(names), "selected": len(selected), "matches": len(set(names).intersection(selected)),
            "points": points, "calls": calls, "elapsed_ms": round(1000 * elapsed),
            "phase": result.get("phase"), "status": result.get("status"), "done": done, "raw_reward": reward,
            "success": len(points) == (ideal if state_goals else len(names)) + 1 and done and reward == 1
            and sorted(selected) == sorted(names)}


def run(root, release, start, count, ordered=False, context_check=False, native=False, boxes=False, grant=False, accessibility=False, preset=False, state_goals=False):
    program = Path(__file__).with_suffix(".mjs")
    cmd = ["node", str(program), str(release)] + (["--context"] if context_check else [])
    if native:
        cmd.append("--native")
    if boxes:
        cmd.append("--checkboxes")
    if grant:
        cmd.append("--fixture-submit")
    if state_goals:
        cmd.append("--state-goals")
    with subprocess.Popen(cmd, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True, encoding="utf8") as agent:
        try:
            if receive(agent) != {"ready": True}:
                raise RuntimeError("Missing handoff")
            with patch.dict(os.environ):
                os.environ.pop("DSH_LOCAL_GROUNDING_KEY", None)
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(channel="msedge", headless=True)
                    context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                    context.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else r.abort())
                    page = context.new_page()
                    ax = BrowserAX(page, preset or state_goals) if accessibility else None
                    seeds = range(start, start + count)
                    def emit(row):
                        if ax:
                            row["adapter"] = "edge-ax"
                        print(json.dumps(row), flush=True)
                    if boxes:
                        for seed in seeds:
                            emit(checkboxes(page, agent, root, seed, grant, ax, preset, state_goals))
                    if ordered:
                        for seed in seeds:
                            emit(sequence(page, agent, root, seed, ax))
                    pool = [] if ordered or boxes else [observe(page, root, "click-button", seed) for seed in seeds]
                    for i, example in enumerate(pool):
                        options = pool[i + 1:] + pool[:i]
                        missing = next(q for q in options if q["name"] not in example["visible"])
                        for kind, donor in (("present", example), ("missing", missing)):
                            emit(trial(page, agent, root, example, donor, kind, ax))
                    browser.close()
            agent.stdin.close()
            if agent.wait(timeout=20):
                raise RuntimeError("Agent failed on close")
        finally:
            if agent.poll() is None:
                agent.kill()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--release", type=Path, default=Path("dist"))
    parser.add_argument("--start", type=int, default=80)
    parser.add_argument("--trials", type=int, default=20)
    parser.add_argument("--sequence", action="store_true", help="Run two ordered clicks on click-button-sequence")
    parser.add_argument("--context", action="store_true", help="Opt in to verification of exact native names")
    parser.add_argument("--native", action="store_true", help="Exact native names, no model or network")
    parser.add_argument("--checkboxes", action="store_true", help="5–12 exact labels followed by Submit")
    parser.add_argument("--fixture-submit", action="store_true", help="Grant sensitive tier in the isolated offline checkbox host")
    parser.add_argument("--ax", action="store_true", help="Use Edge's accessibility tree and live location query")
    parser.add_argument("--preset", action="store_true", help="Set alternating initial checkbox states before the experiment")
    parser.add_argument("--state-goals", action="store_true", help="Use explicit ON/OFF goals for every checkbox")
    args = parser.parse_args()
    if (args.preset or args.state_goals) and not (args.checkboxes and args.ax):
        parser.error("Use --preset or --state-goals only with --checkboxes --ax")
    if (args.native and args.context) or (args.checkboxes and (args.sequence or not args.native)) or (args.fixture_submit and not args.checkboxes):
        parser.error("Use --native alone or with --sequence or --checkboxes [--fixture-submit]")
    if not 2 <= args.trials <= 1000:
        parser.error("Expected 2 to 1000 distinct public inputs")
    run(args.root.resolve(), args.release, args.start, args.trials, args.sequence, args.context, args.native, args.checkboxes, args.fixture_submit, args.ax, args.preset, args.state_goals)

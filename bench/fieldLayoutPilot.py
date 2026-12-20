"""End-to-end native_goal evaluation using unnamed controls in a private Edge instance."""
import argparse
import base64
from collections import Counter
import json
from pathlib import Path
import subprocess
import time

from playwright.sync_api import sync_playwright
from miniWobPilot import BrowserAX, send, receive
from nativeTextPilot import digest, capture, edits

REGULAR = ("right", "below", "mixed")
STOPS = ("duplicate", "occluded", "wrong-side", "renamed", "swapped", "replacement", "implicit")
CASES = (*REGULAR, "preview", *STOPS)


def text_nodes(ax):
    out = []
    for n in ax.session.send("Accessibility.getFullAXTree")["nodes"]:
        if n.get("ignored") or n.get("role", {}).get("value") != "StaticText":
            continue
        node = n["backendDOMNodeId"]
        q = ax.session.send("DOM.getBoxModel", {"backendNodeId": node})["model"]["border"]
        xs, ys = q[::2], q[1::2]
        out.append(dict(id=node, label=n["name"]["value"],
                        box=[round(2*min(xs)), round(2*(min(ys)-50)), round(2*max(xs)), round(2*(max(ys)-50))]))
    return out


def tree(ax):
    out = []
    for kind, nodes in [("text", text_nodes(ax)), ("edit", edits(ax))]:
        for row in nodes:
            l, t, r, b = row["box"]
            out.append(dict(role=kind, source="L1-tree", name=row["label"],
                            state="enabled" if row.get("enabled", True) else "disabled",
                            rect=dict(x=l/320, y=t/320, width=(r-l)/320, height=(b-t)/320)))
    return out


def hit(ax, nx, ny):
    # Chromium returns the enclosing span at a text pixel. Only accept the
    # exact, unoccluded text child, never the parent's visible text aggregate.
    res = ax.hit(nx, ny)
    if res.get("controlType") == "Edit":
        return dict(res, classification="text")
    x, y = int(nx*160), 50+int(ny*160)
    obj = ax.session.send("DOM.getNodeForLocation", {"x": x, "y": y})
    parent = ax.session.send("DOM.describeNode", {"backendNodeId": obj["backendNodeId"], "depth": 1})["node"]
    ids = {v["backendNodeId"] for v in [parent, *parent.get("children", [])]}
    for row in text_nodes(ax):
        l, t, r, b = row["box"]
        if row["id"] in ids and l <= 2*x < r and t <= 2*(y-50) < b:
            return dict(available=True, classification="text", controlType="Text", enabled=True, name=row["label"])
    return res


def reference(ax, anchor):
    if not anchor:
        return None
    l, t, r, b = anchor["box"]
    point = hit(ax, (l+r)/640, (t+b)/640)
    if point.get("name") != anchor["label"] or point.get("controlType") != "Text":
        return None
    return next((n for n in text_nodes(ax) if n["box"] == anchor["box"] and n["label"] == anchor["label"]), None)


def identity(row, ref, side, value):
    return digest(json.dumps([row["token"], ref, side, value], sort_keys=True))


def inspect(ax, fields):
    rows = []
    controls = edits(ax)
    for f in fields:
        current = next((e for e in controls if not e["label"] and e["box"] == f["box"] and e["enabled"]), None)
        ref = reference(ax, f.get("anchor"))
        if f["label"] or not current or not ref:
            return {"available": False}
        name = f["anchor"]
        token = identity(current, ref, name["side"], f["expected"])
        state = "empty" if current["value"] == "" else "matched" if current["value"] == f["expected"] else "other"
        rows.append(dict(state=state, token=token, focused=current["focused"]))
    return dict(available=True, fields=rows)


def setup(page, seed, case):
    # The two controls have no label elements, ARIA names, IDs or placeholders.
    # DOM and visual order vary independently of instruction order.
    cn = seed % 2
    labels = ["城市", "团队"] if cn else ["City", "Team"]
    values = ["杭州西湖", "北方工程部"] if cn else ["Vesper217", "Beryl904"]
    sides = ["below" if case == "below" or (case == "mixed" and i == 1) else "right" for i in range(2)]
    fragments = []
    commands = []
    for i, (label, side, value) in enumerate(zip(labels, sides, values)):
        name = labels[0] if case == "duplicate" else label
        top = 55 + 66*((seed//2+i) % 2) + seed % 6
        left = 4 + (seed*7+i*3) % 10
        x, y = (left+47, top) if side == "right" else (left, top+22)
        caption = f'<span style="left:{left}px;top:{top}px">{name}:</span>'
        edit = f'<input style="left:{x}px;top:{y}px"/>'
        fragments.append((edit, caption) if seed % 3 else (caption, edit))
        if case == "wrong-side":
            side = "below"
        direction = ("右侧" if side == "right" else "下方") if cn else ("right of" if side == "right" else "below")
        if case in ("implicit", "preview"):
            commands.append(f"在「{label}」中输入「{value}」" if cn else f'Fill "{label}" with "{value}"')
        else:
            commands.append(f"在「{label}」{direction}的输入框中输入「{value}」" if cn else
                            f'Fill the field {direction} "{label}" with "{value}"')
    order = [1, 0] if seed % 5 < 2 else [0, 1]
    form = "".join("".join(fragments[i]) for i in order)
    page.goto("about:blank")
    page.set_content('<style>span,input{position:absolute;font:13px/18px Arial}input{width:92px;'
                     'height:18px;padding:0;border:1px solid #888}body{margin:0}</style>'+form)
    if case == "occluded":
        page.locator("span").nth(order.index(1)).evaluate("""el => {
           const r=el.getBoundingClientRect(), b=document.createElement("div");
           b.style.cssText="position:absolute;background:black;z-index:9;width:48px;height:18px;left:"+r.x+"px;top:"+r.y+"px";
           document.body.appendChild(b);
        }""")
    page.evaluate("""() => {window.audit=[]; document.addEventListener("input",e =>
                   audit.push([...document.querySelectorAll("input")].indexOf(e.target)), true)}""")
    return ("，" if cn else " and ").join(commands), [values[i] for i in order], [order.index(i) for i in (0,1)]

def trial(agent, page, ax, seed, case, arm):
    page.mouse.move(0, 0)
    goal, expected, order = setup(page, seed, case)
    assert len(edits(ax)) == 2 and not any(row["label"] or row["value"] for row in edits(ax))
    frame = digest(capture(page))
    start = time.perf_counter()
    send(agent, dict(goal=goal, preview=case == "preview"))
    calls = Counter()
    for _ in range(400):
        req = receive(agent)
        method = req.pop("method")
        calls[method] += 1
        if method == "result":
            break
        if method == "tree":
            reply = tree(ax)
        elif method == "capture":
            reply = base64.b64encode(capture(page)).decode()
        elif method == "hit":
            reply = hit(ax, req["nx"], req["ny"])
        elif method == "inspect":
            reply = inspect(ax, req["fields"])
        elif method == "focus":
            current = next((e for e in edits(ax) if e["focused"]), None)
            reply = {"available": False}
            if current:
                l, t, r, b = current["box"]
                reply = dict(available=True, control_type="EditControl",
                             rect=dict(x=l/320, y=t/320, width=(r-l)/320, height=(b-t)/320))
        elif method == "click":
            assert calls[method] <= 2 and 0 <= req["x"] < 320 and 0 <= req["y"] < 320
            page.mouse.click(req["x"]/2, 50+req["y"]/2)
            if case == "renamed":
                page.locator("span").nth(order[0]).evaluate("s => s.textContent='New:'")
            if case == "replacement":
                page.locator("span").nth(order[0]).evaluate("s => s.replaceWith(s.cloneNode(true))")
            reply = True
        elif method == "type":
            assert calls[method] <= 2
            anchor = req.get("anchor")
            ref = reference(ax, anchor)
            current = next(e for e in edits(ax) if e["focused"])
            assert ref and not current["value"] and current["enabled"]
            assert identity(current, ref, anchor["side"], req["text"]) == req["token"]
            page.keyboard.insert_text(req["text"])
            matched = next(e for e in edits(ax) if e["focused"])["value"] == req["text"]
            reply = dict(typed_chars=len(req["text"]), value_match=dict(available=True, matched=matched))
            if case == "swapped":
                page.evaluate("""() => { const [a,b]=document.querySelectorAll("span");
                    [a.textContent,b.textContent]=[b.textContent,a.textContent] }""")
        else:
            raise RuntimeError("Unexpected input port")
        send(agent, reply)
    else:
        raise RuntimeError("Too many calls")
    ms = round(1000*(time.perf_counter()-start), 2)
    values, events = page.evaluate("[[...document.querySelectorAll('input')].map(e=>e.value),audit]")
    return dict(case=case, seed=seed, arm=arm, instruction=digest(goal), frame=frame, order=order,
                events=events, exact=values == expected, untouched=not any(values), ms=ms,
                correct_prefix=all(v == expected[i] if i in events else not v for i, v in enumerate(values)),
                clicks=calls["click"], writes=calls["type"], **req)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path)
    parser.add_argument("--count", type=int, default=12)
    parser.add_argument("--start", type=int, default=7100)
    args = parser.parse_args()
    if not __debug__ or not 0 < args.count <= 1000:
        raise RuntimeError("Requires assertions and nonempty bounded trials")
    agents = {}
    try:
        for name, folder in [("previous", args.previous), ("current", args.current)]:
            cmd = ["node", str(Path(__file__).with_name("nativeTextHost.mjs")), str(folder.resolve()), "--layout"]
            agents[name] = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8")
            assert receive(agents[name]) == {"ready": True}
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", headless=True)
            context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
            context.route("**/*", lambda route: route.abort())
            page = context.new_page()
            ax = BrowserAX(page)
            for case in CASES:
                for seed in range(args.start, args.start+args.count):
                    arms = list(agents) if case in REGULAR else ["current"]
                    for arm in (arms if seed % 2 == 0 else reversed(arms)):
                        print(json.dumps(trial(agents[arm], page, ax, seed, case, arm)), flush=True)
            browser.close()
    finally:
        for agent in agents.values():
            agent.stdin.close()
            agent.wait(timeout=10)


if __name__ == "__main__":
    main()

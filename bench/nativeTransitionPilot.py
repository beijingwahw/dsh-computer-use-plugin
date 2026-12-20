"""Paired, offline Edge interactions. The host cannot read the environment reward."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import random
import subprocess
import time

from miniWobPilot import BrowserAX, dispatch, receive, sync_playwright

CASES = ("appear", "enable", "tab", "chain", "confirm", "inert", "covered", "twin",
         "wrong-role", "premature", "lost-tab", "disabled", "ordinary", "risk")


def fixture(page, seed, case):
    # set_content alone may keep the prior document's global lexical bindings.
    page.goto("about:blank")
    rng = random.Random(seed)
    x, y = rng.randint(3, 18), rng.randint(63, 84)
    delay = rng.choice([120, 480, 750, 930])
    tab = case in ("tab", "lost-tab")
    first = 'role="tab" aria-selected="false"' if tab else ''
    start = "disabled" if case == "enable" else "" if case == "premature" else "hidden"
    # The page owns the outcome; clicks are recorded through native browser events.
    page.set_content(f"""<!doctype html><style>
    button, #cover {{position:absolute;width:58px;height:22px;margin:0;padding:0;left:{x}px;top:{y}px}}
    #next, #cover {{left:{x+72}px;top:{y+45}px}}
    #twin {{top:{y+45}px}} #end {{top:{y+98}px}}
    #cover {{opacity:0;z-index:10}}
    </style>
    <button id="first" {first}>Open</button>
    <button id="next" {start}>Next</button>
    <button id="twin" hidden>Next</button>
    <button id="end" hidden>Done</button>
    <div id="cover" hidden></div>
    <script>
    window.WOB_DONE_GLOBAL=false;
    const c = {json.dumps(case)}, el = id => document.getElementById(id);
    const path = [], marks = [];
    document.addEventListener('click', e => {{
      path.push(e.target.id); marks.push(Math.round(performance.now()));
      if (e.target.id==='first') {{
        if(c==='tab') el('first').setAttribute('aria-selected','true');
        setTimeout(()=>{{
          el('next').hidden=false;
          el('next').disabled=c==='disabled';
          if(c==='covered') el('cover').hidden=false;
          if(c==='twin') el('twin').hidden=false;
          if(c==='wrong-role') el('next').setAttribute('role','checkbox');
        }},{delay});
      }}
      if(e.target.id==='next' && ['chain','confirm'].includes(c))
        setTimeout(()=>el('end').hidden=false, 340);
    }},true);
    </script>""")
    goal = "Click " + ("tab" if tab else "button") + " Open, then click button Next when it "
    goal += "becomes enabled" if case == "enable" else "appears"
    if case == "chain":
        goal += ", then click button Done when it appears"
    if case in ("confirm", "inert"):
        goal += ", then verify button Done appears"
    if case == "ordinary":
        goal = "Click button Open, then click button Next"
    if case == "risk":
        goal = "Click button Open, then click button Delete when it appears"
    if seed % 2 and case in ("appear", "enable", "tab", "chain", "confirm", "inert"):
        goal = ("切换到「Open」标签页" if tab else "点击「Open」按钮")
        goal += "，等到「Next」按钮" + ("可用" if case == "enable" else "出现") + "后点击它"
        if case == "chain":
            goal += "，等到「Done」按钮出现后点击它"
        if case in ("confirm", "inert"):
            goal += "，然后确认「Done」按钮出现"
    return goal + ".", delay


def episode(page, ax, agent, task, seed, pages):
    page.mouse.move(0, 0)
    if pages:
        page.goto((pages / (task + ".html")).resolve().as_uri())
        page.evaluate("n => { Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal(); }", seed)
        page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
        instruction = page.evaluate("core.getUtterance()")
        # Passive event clock only. Never rewrite the task, its timers or its grader.
        page.evaluate("""() => {
          window.recordedClicks=[];
          document.addEventListener('click',e=>recordedClicks.push([e.target.innerText,Date.now()]),true);
        }""")
        delay = None
    else:
        instruction, delay = fixture(page, seed, task)
    frame = page.screenshot(clip={"x": 0, "y": 50, "width": 160, "height": 160}, animations="disabled")
    start = time.monotonic()
    points, calls, receipt = dispatch(page, agent, instruction, 6, ax)
    elapsed = round((time.monotonic() - start) * 1000)
    if pages:
        done, reward, log = page.evaluate("[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL, recordedClicks]")
        names, marks = [v[0] for v in log], [v[1] for v in log]
        terminal = {"done": done, "raw_reward": reward}
    else:
        names, marks, revealed, selected = page.evaluate("[path, marks, !el('end').hidden, el('first').ariaSelected]")
        terminal = {"revealed": revealed, "selected": selected, "delay": delay}
    return {"task": task, "seed": seed, "instruction": instruction,
            "frame_sha256": hashlib.sha256(frame).hexdigest(), "points": points, "calls": calls,
            "elapsed_ms": elapsed, "events": names, "relative_ms": [m - marks[0] for m in marks],
            "terminal": terminal, "status": receipt["status"], "phase": receipt.get("phase"),
            "transitions": receipt.get("transitions"), "summary": receipt.get("summary")}


def run(release, enabled, pages, start, count):
    cmd = ["node", str(Path(__file__).with_name("miniWobPilot.mjs")), str(release), "--native", "--raw-goal"]
    if enabled:
        cmd.append("--transitions")
    digest = json.loads((release / ".manifest.json").read_bytes())["contentDigest"]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8") as agent:
        try:
            if receive(agent) != {"ready": True}:
                raise RuntimeError("Host not ready")
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel="msedge", headless=True)
                context = browser.new_context(viewport={"width": 500, "height": 320}, device_scale_factor=2)
                context.route("**/*", lambda r: r.continue_() if pages and r.request.url.startswith("file:") else r.abort())
                page = context.new_page()
                ax = BrowserAX(page, with_state=True)
                for seed in range(start, start + count):
                    for task in (["button-delay"] if pages else CASES):
                        row = episode(page, ax, agent, task, seed, pages)
                        row.update(browser=browser.version, digest=digest, enabled=enabled)
                        print(json.dumps(row, separators=(",", ":")), flush=True)
                browser.close()
        finally:
            agent.stdin.close()
            agent.wait(timeout=15)
        if agent.returncode:
            raise RuntimeError("Host failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", type=Path, default=Path("dist"))
    parser.add_argument("--pages", type=Path, help="Unmodified MiniWoB++ html/miniwob directory. Omit for controlled pages.")
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--count", type=int, required=True)
    parser.add_argument("--enabled", action="store_true")
    args = parser.parse_args()
    run(args.release.resolve(), args.enabled, args.pages, args.start, args.count)

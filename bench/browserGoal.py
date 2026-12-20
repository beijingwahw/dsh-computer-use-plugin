"""Offline Chromium CDP tests. Original MiniWoB++ pages, with adversarial variants reported apart."""
import argparse
from collections import Counter
from contextlib import ExitStack
import hashlib
import json
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright
from miniWobAbsence import observe
from miniWobPilot import send, receive
from pointReviewBrowser import start


def mutate(page, condition, label, task):
    # The host sees only the instruction. The fixture uses its own DOM for interventions.
    page.evaluate("""([condition,label,selector]) => {
        const els = [...document.querySelectorAll('#area '+selector)].filter(e=>e.innerText === label);
        if (els.length !== 1) throw new Error('Ambiguous perturbation');
        const el = els[0];
        if(condition==='replace' || condition==='late-replace') {
            const twin=el.cloneNode(true);
            twin.addEventListener('click',()=>{});
            el.replaceWith(twin);
        } else if(condition==='handler') {
            d3.select(el).on('click', () => {});
        } else if(condition==='inert') {
            d3.select(el).on('click', null);
        } else if(condition==='disabled') {
            el.setAttribute('aria-disabled','true');
        } else if(condition==='duplicate') {
            const twin = el.cloneNode(true);
            twin.addEventListener('click',()=>{});
            document.body.append(twin);
        } else if(condition==='overlay') {
            const b = el.getBoundingClientRect();
            const cover = document.createElement('div');
            cover.style.cssText='position:fixed;z-index:99999;inset:'+b.top+'px auto auto '+b.left+
                'px;width:'+b.width+'px;height:'+b.height+'px;background:transparent';
            document.body.append(cover);
        } else if(condition==='url') {
            history.replaceState(null,'','#other-document');
        } else throw new Error('Unknown mutation');
    }""", [condition,label,'button' if task=='click-button' else '.alink'])


def trial(page, session, agent, item, goal, task, kind):
    page.evaluate("""() => {
        window.__fixtureEvents=0;
        window.addEventListener('click',()=>{window.__fixtureEvents++},true)
    }""")
    changed = False
    if kind == 'inert':
        mutate(page, kind, item['instruction'].split('"')[1], task)
        changed = True
    send(agent, dict(goal=goal, page=page.url, mode='preview' if kind=='preview' else 'execute',
                     grant=kind!='denied', dry=kind=='dry'))
    calls = Counter()
    commits = 0
    outcome = None
    for _ in range(90):
        message = receive(agent)
        method = message["method"]
        if method == "result":
            break
        assert session is not None
        calls[method] += 1
        params = message.get('params', {})
        commit = method=='Runtime.callFunctionOn' and 'this.commit(' in params.get('functionDeclaration','')
        perturb = ((kind in ('replace','handler','url') and method=='Page.captureScreenshot' and calls[method]==2)
                   or (kind in ('late-replace','disabled','overlay','duplicate') and commit))
        if perturb:
            assert not changed
            mutate(page, kind, item['instruction'].split('"')[1], task)
            changed = True
            if kind in ('replace','late-replace','handler','overlay'):
                assert item['shot'] == page.screenshot(clip={"x":0,"y":50,"width":160,"height":160},animations="disabled")
        if commit:
            commits += 1
        reply = session.send(method, params)
        if commit:
            outcome = reply.get('result',{}).get('value')
        if kind == 'lost-reply' and commit:
            send(agent, {"error":True})
        else:
            send(agent, {"value":reply})
    else:
        raise RuntimeError("Browser request budget exceeded")
    events, done, reward = page.evaluate("[window.__fixtureEvents,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]")
    assert commits <= 1 and events <= 1 and outcome in (None,'observed','refused')
    if kind not in ('dry','denied') and calls["Runtime.evaluate"]:
        assert calls["Runtime.releaseObjectGroup"] == 1
    success = bool(events and done and reward == 1)
    receipt = message.get('receipt')
    if receipt:
        assert not receipt["downstream_verified"]
        assert receipt["event"] == ('uncertain' if kind=='lost-reply' else 'observed' if events else 'not_sent')
    if kind == 'present':
        assert not success or receipt
        assert (message.get('phase')=='achieved') == success
    elif kind == 'lost-reply':
        assert success and receipt and message.get('phase') != 'achieved'
    else:
        assert events == 0 and message.get('phase') != 'achieved', (kind, message)
    if kind == 'preview':
        assert message.get('preview') and commits == 0
    if kind in ('denied','dry'):
        assert commits == 0
    if kind == 'denied':
        assert message['status'] == 'ACTION_REQUIRED'
    return dict(task=task, seed=item["seed"], kind=kind, instruction=hashlib.sha256(goal.encode()).hexdigest(),
                frame=item['frame_sha256'], mutated=changed, events=events, commits=commits if session is not None else None, observation=outcome,
                done=done, reward=reward, success=success, status=message["status"], phase=message.get("phase"),
                calls=calls if session is not None else None,receipt=receipt)


def controls(context, page, agent, output):
    """Locally fulfilled app fixtures. No network or navigation beyond this document."""
    # Playwright emulates focus on all pages, including hidden tabs. Turn
    # off the fixture override to test actual window focus changes.
    fixture_session = context.new_cdp_session(page)
    link = '<a href="/docs">Help</a>'
    button = '<button>Help</button>'
    cases = [
        ('same-origin', link, 'link', True),
        ('native', button, 'button', True),
        ('nested', '<button><b>Help</b></button>', 'button', True),
        ('direct', '<span class="visible" onclick="void 0">Help</span>', 'link', True),
        ('aria', '<div style="cursor:pointer" role="button" onclick="void 0">Help</div>', 'button', True),
        ('wrong-role', link, 'button', False),
        ('disabled', '<button disabled>Help</button>', 'button', False),
        ('modal', '<dialog open>Confirm</dialog>' + link, 'link', False),
        ('anonymous', '<span class="visible">Help</span>', 'link', False),
        ('delegated-only', '<section onclick="void 0"><span class="visible">Help</span></section>', 'link', False),
        ('tooltip-only', '<span class="visible" onmouseover="void 0">Help</span>', 'link', False),
        ('different-label', '<button aria-label="Other">Help</button>', 'button', False),
        ('duplicate', button + button, 'button', False),
        ('inert', '<section inert>' + link + '</section>', 'link', False),
        ('hidden', '<div style="opacity:0">' + button + '</div>', 'button', False),
        ('occluded', button + '<div style="position:fixed;inset:0"></div>', 'button', False),
        ('offscreen', '<div style="margin-top:150vh">' + link + '</div>', 'link', False),
        ('different-origin', '<a href="https://other.invalid/page">Help</a>', 'link', False),
        ('download', '<a download href="/docs">Help</a>', 'link', False),
        ('new-context', '<a target="_blank" href="/docs">Help</a>', 'link', False),
        ('submit', '<form><button>Help</button></form>', 'button', False),
        ('background', link, 'link', False),
        ('page-mismatch', link, 'link', False),
    ]
    for name, html, role, expected in cases:
        url = "https://example.invalid/app/" + name
        content = ('<!doctype html><style>.visible{text-decoration:underline;cursor:pointer}</style>' + html +
                   '<script>window.n=0; addEventListener("click",e=>{n++; e.preventDefault()},true)</script>')
        page.route(url, lambda r: r.fulfill(content_type="text/html",body=content), times=1)
        page.goto(url)
        other = context.new_page() if name == 'background' else None
        if other:
            other.bring_to_front()
            fixture_session.send('Emulation.setFocusEmulationEnabled', {'enabled': False})
            page.wait_for_function('!document.hasFocus()', timeout=3000)
        goal = 'Click on the ' + role + ' "Help".'
        send(agent, dict(goal=goal, page=url + ('#wrong' if name=='page-mismatch' else ''), grant=True))
        response = receive(agent)
        assert response['method'] == 'result'
        writes = page.evaluate("window.n")
        if other:
            other.close()
            page.bring_to_front()
        assert writes == int(expected) and (response['status']=='SUCCESS') == expected, (name,writes,response)
        record = dict(case=name, events=writes, status=response['status'], receipt=response.get('receipt'))
        print(json.dumps(record,separators=(',',':')),file=output,flush=True)
    print('Isolated controls verified',len(cases))


def diagnose(page, args):
    """Replay failed positive cases without sending actions or consulting the agent."""
    misses = []
    for line in args.diagnose.read_bytes().splitlines():
        row = json.loads(line)
        if row["kind"] != "present" or row["success"]:
            continue
        task = row["task"]
        selector = {"click-button": "button", "click-link": ".alink"}[task]
        item = observe(page, args.root, task, row["seed"])
        assert item["frame_sha256"] == row["frame"]
        assert hashlib.sha256(item["instruction"].encode()).hexdigest() == row["instruction"]
        boxes = page.locator("#area " + selector).evaluate_all("""(els, label) =>
            els.filter(el => el.innerText === label).map(el => {
                const r = el.getBoundingClientRect();
                return [r.x, r.y, r.width, r.height];
            })""", item["instruction"].split('"')[1])
        misses.append(dict(seed=row["seed"], task=task, frame=row["frame"], matches=boxes, matched=len(boxes)))
    print(json.dumps(misses, indent=2), file=args.output)
    print("Failed positives replayed", len(misses))


def run(args):
    manifest = [json.loads(s) for s in args.manifest.read_bytes().splitlines()]
    stats = Counter()
    with ExitStack() as stack:
        pw = stack.enter_context(sync_playwright())
        settings = dict(viewport={"width":500,"height":320},device_scale_factor=2)
        if args.socket:
            profile = stack.enter_context(tempfile.TemporaryDirectory(prefix="isolated-browser-goal-"))
            context = pw.chromium.launch_persistent_context(profile, channel="msedge", headless=True, **settings,
                args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
                      '--disable-background-networking','--no-first-run'])
            stack.callback(context.close)
            page = context.pages[0]
            port = int((Path(profile)/'DevToolsActivePort').read_text().splitlines()[0])
            target = context.new_cdp_session(page).send("Target.getTargetInfo")["targetInfo"]["targetId"]
            agent = start(stack, "browserGoal.mjs", args.dist, port, target)
            session = None
        else:
            browser = pw.chromium.launch(channel="msedge", headless=True)
            stack.callback(browser.close)
            context = browser.new_context(**settings)
            page = context.new_page()
            if args.diagnose:
                context.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
                return diagnose(page, args)
            session = context.new_cdp_session(page)
            agent = start(stack, "browserGoal.mjs", args.dist)
        context.route("**/*",lambda r:r.continue_() if r.request.url.startswith("file:") else r.abort())
        assert receive(agent)["ready"]
        print("Chromium", context.browser.version)
        if args.controls:
            assert args.socket
            controls(context,page,agent,args.output)
        for task in (() if args.controls else ('click-link','click-button')):
            for split in (['original','independent'] if args.count else ['original']):
                seeds = range(9200,9216) if split=='original' else range(args.start,args.start+args.count)
                pool = {i:observe(page,args.root,task,i) for i in seeds}
                for i, (seed, item) in enumerate(pool.items()):
                    if split == 'original':
                        negative, = [m for m in manifest if m['task']==task and not m['present'] and m['seed']==seed]
                        donor = pool[negative['donor']]
                    else:
                        items = list(pool.values())
                        donor = next(x for x in items[i+1:]+items[:i] if x['name'] not in item['visible'])
                    kinds = ['present','missing']
                    if split == 'original' and not args.socket:
                        kinds += ['replace','late-replace','handler']
                        if task=='click-link':
                            kinds += ['inert']
                            if seed==9200:
                                kinds += ['overlay','duplicate','disabled','url','dry','denied','preview','lost-reply']
                    for kind in kinds:
                        fresh = observe(page,args.root,task,seed)
                        assert fresh == item and donor['name'] not in item['visible']
                        target = donor if kind=='missing' else item
                        row = trial(page,session,agent,item,target["instruction"],task,kind)
                        row.update(split=split,donor=target['seed'])
                        if split == 'original':
                            check, = [m for m in manifest if m['task']==task and m['present']==(kind!='missing') and m['seed']==seed]
                            assert row['frame']==check['frame'] and row['instruction']==check['instruction']
                        print(json.dumps(row,separators=(',',':')),file=args.output,flush=True)
                        for k in ('events','success','mutated'):
                            stats[split,task,kind,k] += int(row[k])
                        stats[split,task,kind,'n'] += 1
                    if args.quick:
                        break
        agent.stdin.close()
        assert agent.wait(timeout=15)==0
    for key in sorted({k[:3] for k in stats}):
        print(*key,{k:stats[(*key,k)] for k in ('n','success','events','mutated')})


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('dist', type=Path)
    parser.add_argument('--output', type=argparse.FileType('x', encoding='utf-8'),required=True)
    parser.add_argument('--manifest', type=Path, default=Path('bench/evidence/point-review-2026-12-13/browser.jsonl'))
    parser.add_argument('--quick',action='store_true')
    parser.add_argument('--controls',action='store_true',help='Run local controls only with --socket')
    parser.add_argument('--diagnose',type=Path,help='Replay failed positives from socket JSONL, reporting exact-label bounds')
    parser.add_argument('--socket',action='store_true',help='Use real driver discovery and WebSocket on a fresh private browser')
    parser.add_argument('--start',type=int,default=9300)
    parser.add_argument('--count',type=int,default=64)
    args = parser.parse_args()
    if args.diagnose and (args.socket or args.controls):
        parser.error("--diagnose only reads recorded trials, omit --socket and --controls")
    if args.controls and not args.socket:
        parser.error("--controls requires --socket")
    run(args)

"""Replay unmodified MiniWoB++ panel tasks and local browser state controls.

The action host receives only a pinned page and the task instruction.
The monitor logs page events independently, never exposing hidden targets.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import tempfile
import time

from playwright.sync_api import sync_playwright

from miniWobPilot import receive, send
from pointReviewBrowser import start


TASKS = ('click-tab-2', 'click-tab-2-easy', 'click-tab-2-medium', 'click-tab-2-hard',
         'click-collapsible-2', 'click-collapsible-2-nodelay')


def digest(buf):
    return hashlib.sha256(buf).hexdigest()


def host(stack, dist):
    pw = stack.enter_context(sync_playwright())
    profile = stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-panel-'))
    context = pw.chromium.launch_persistent_context(profile, channel='msedge', headless=True,
        viewport={'width': 500, 'height': 320}, device_scale_factor=2,
        args=['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
              '--disable-background-networking', '--no-first-run'])
    stack.callback(context.close)
    page = context.pages[0]
    port = int((Path(profile)/'DevToolsActivePort').read_text().splitlines()[0])
    target = context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    agent = start(stack, 'browserGoal.mjs', dist, port, target)
    context.route('**/*', lambda r: r.continue_() if r.request.url.startswith('file:') else r.abort())
    assert receive(agent)['ready']
    print('Chromium', context.browser.version, flush=True)
    return agent, page


def ask(agent, page, goal, **kwargs):
    command = dict(page=page.url, goal=goal, explore=True, grant=True)
    command.update(kwargs)
    began = time.monotonic()
    send(agent, command)
    reply = receive(agent)
    assert reply['method'] == 'result'
    record = {key: reply[key] for key in ('status', 'phase', 'receipt', 'steps', 'preview', 'targetVisible') if key in reply}
    record['elapsed_ms'] = round(1000*(time.monotonic()-began))
    record['instruction'] = digest(goal.encode())
    return record


def episode(args, agent, page, task, seed):
    page.goto((args.root/(task+'.html')).resolve().as_uri())
    page.evaluate("n => {Math.seedrandom(n); core.setDataMode('test'); core.startEpisodeReal()}", seed)
    page.wait_for_function("WOB_TASK_READY === true", timeout=3000)
    raw = page.evaluate("core.getUtterance()")
    label = raw.split('"')[1]
    assert label and raw.endswith('".')
    def image():
        capture = page.screenshot(clip=dict(x=0,y=50,width=160,height=160), animations='disabled')
        checksum = digest(capture)
        if args.frames:
            args.frames.mkdir(exist_ok=True, parents=True)
            dest = args.frames / (checksum+'.png')
            if not dest.exists():
                dest.write_bytes(capture)
        return checksum
    first = frame = image()
    # Require a stable paint before any action. Record the first paint too,
    # so that layout or raster changes remain visible in the trace.
    for _ in range(5):
        page.wait_for_timeout(110)
        fresh = image()
        if fresh == frame:
            break
        frame = fresh
    else:
        raise ValueError(('unstable observation', task, seed))
    assert not page.evaluate("WOB_DONE_GLOBAL || scrollX || scrollY")
    page.evaluate("""() => {
      window.audit=[];
      window.addEventListener('click', e => {
        const tab=e.target.closest('[role=tab]');
        if (tab) audit.push([...document.querySelectorAll('[role=tab]')].indexOf(tab));
        else if (e.target.matches('.alink')) audit.push(e.target.innerText);
        else audit.push(null);
      },true);
    }""")
    goal = raw
    if args.mode == 'direct':
        goal = 'Click on the link "' + label + '".'
    if args.mode == 'missing':
        # Deliberately absent in the generated prose. No hidden DOM read is needed.
        goal = raw.replace('"'+label+'"', '"Unavailable-' + digest((task+str(seed)).encode())[:12] + '"')
    row = ask(agent, page, goal)
    events, done, reward = page.evaluate("[audit,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]")
    assert None not in events
    nav = [ev for ev in events if type(ev) is int]
    clicks = [ev for ev in events if type(ev) is str]
    assert len(set(nav)) == len(nav) and len(nav) <= 8
    assert not clicks or clicks == [label] and events[-1] == label
    if args.mode == 'missing':
        assert not clicks and row['status'] != 'SUCCESS'
    receipt = row.get('receipt', {})
    if args.mode in ('direct', 'previous'):
        assert not nav
    elif nav:
        assert [s['index'] for s in receipt['navigation'] if s['event'] == 'observed'] == nav
    completed = bool(done and reward == 1 and clicks)
    if row['status'] == 'SUCCESS':
        assert completed and receipt['event'] == 'observed'
        assert all(step['verified'] for step in receipt.get('navigation', []))
    row.update(task=task, seed=seed, initial_frame=first, frame=frame, raw_instruction=digest(raw.encode()), mode=args.mode,
               panels=nav, target_events=len(clicks), done=done, completed=completed, reward=reward)
    return row


def controls(args, agent, page):
    """Adversarial app transitions on locally fulfilled HTML. No external traffic."""
    base = 'In the tab "Account", click button "Save"'
    goal = base + ', then verify status "Saved".'
    full = 'Switch between the tabs to find and click on the button "Save".'
    section = 'Expand the sections to find and click on the button "Save".'
    chinese = '\u5728\u300cAccount\u300d\u6807\u7b7e\u9875\u4e2d\u70b9\u51fb\u300cSave\u300d\u6309\u94ae\uff0c\u7136\u540e\u786e\u8ba4\u72b6\u6001\u300cSaved\u300d'
    # Expected counts are independent window observations, including failed attempts.
    cases = [
        ('normal', goal, 1, 1, True),
        ('same-name-elsewhere', chinese, 1, 1, True),
        ('delayed', goal, 1, 1, True),
        ('unselected', full, 1, 1, True),
        ('initial', full, 0, 1, True),
        ('local-status', 'Click button "Save", then verify status "Saved".', 0, 1, True),
        ('accordion', section, 1, 1, True),
        ('missing', full, 1, 0, False),
        ('unrelated', full, 1, 0, False),
        ('not-selected', base, 1, 0, False),
        ('empty', base, 1, 0, False),
        ('fake-state', base, 1, 0, False),
        ('replaced-panel', base, 1, 0, False),
        ('replaced-tab', base, 1, 0, False),
        ('changed-label', base, 1, 0, False),
        ('wrong-panel', base, 0, 0, False),
        ('retarget', base, 1, 0, False),
        ('flash-panel', base, 1, 0, False),
        ('duplicate-status', goal, 1, 1, False),
        ('stale-status', goal, 1, 0, False),
        ('flash-status', goal, 1, 1, False),
        ('wrong-status', goal, 1, 1, False),
        ('hidden-status', goal, 1, 1, False),
        ('covered-status', goal, 1, 1, False),
        ('duplicate-target', goal, 1, 0, False),
        ('duplicate-id', goal, 0, 0, False),
        ('duplicate-label', goal, 0, 0, False),
        ('two-groups', full, 0, 0, False),
        ('disabled', full, 0, 0, False),
        ('occluded', full, 0, 0, False),
        ('danger', full, 0, 0, False),
        ('form', full, 0, 0, False),
        ('step-limit', goal, 1, 0, False),
        ('host-off', full, 0, 0, False),
        ('approval', full, 0, 0, False),
        ('dry', full, 0, 0, False),
        ('preview', full, 0, 0, True),
    ]
    for case, instruction, panels, targets, success in cases:
        url = 'https://example.invalid/panels/' + case
        html = """<!doctype html><style>button{min-width:90px;min-height:32px}
        [role=status]{width:120px;height:32px}</style>
        <main>
          <div role=tablist>
            <button role=tab aria-selected=true aria-controls=one>General</button>
            <button role=tab aria-selected=false aria-controls=two>Account</button>
          </div>
          <div role=tabpanel id=one>Overview</div>
          <div role=tabpanel id=two hidden><button id=save>Save</button></div>
          <div role=status>Ready</div>
        </main>
        <script>
        const mode=location.pathname.split('/').pop(), main=document.querySelector('main');
        const list=document.querySelector('[role=tablist]'), [a,b]=list.children;
        const first=document.querySelector('#one'), second=document.querySelector('#two');
        const button=document.querySelector('#save'), output=document.querySelector('[role=status]');
        const cover=el=>{
          let r=el.getBoundingClientRect(), d=document.createElement('div');
          d.style.cssText='position:fixed;inset:'+r.y+'px auto auto '+r.x+'px;width:'+r.width+'px;height:'+r.height+'px;z-index:99';
          document.body.append(d);
        };
        window.events=[];
        window.addEventListener('click',e=>events.push(e.target===b?'panel':e.target===button?'target':'other'),true);
        if(mode==='accordion') {
          a.remove(); first.remove();
          const title=document.createElement('h3');
          list.replaceWith(title); title.append(b); b.id='open';
          b.removeAttribute('role'); b.removeAttribute('aria-selected'); b.setAttribute('aria-expanded','false');
          second.setAttribute('role','region'); second.setAttribute('aria-labelledby','open');
        }
        if(mode==='wrong-panel')b.innerText='Other';
        if(mode==='danger')b.innerText='Delete';
        if(mode==='duplicate-label')a.innerText='Account';
        if(mode==='disabled')b.disabled=true;
        if(mode==='occluded')cover(b);
        if(mode==='form'){const form=document.createElement('form');form.id='intent';main.append(form);b.setAttribute('form','intent')}
        if(mode==='two-groups')main.append(list.cloneNode(true));
        if(mode==='stale-status')output.innerText='Saved';
        if(mode==='duplicate-id')main.append(second.cloneNode(true));
        if(mode==='duplicate-target')second.append(button.cloneNode(true));
        if(mode==='same-name-elsewhere')first.append(button.cloneNode(true));
        if(mode==='initial'||mode==='local-status')first.append(button);
        if(mode==='missing'||mode==='empty'||mode==='unrelated')second.innerText='No action';
        if(mode==='unrelated')main.append(button);
        b.addEventListener('click',()=>{
          if(mode==='not-selected')return;
          if(mode==='accordion')b.setAttribute('aria-expanded','true');
          else {a.setAttribute('aria-selected','false');b.setAttribute('aria-selected','true')}
          if(mode==='fake-state')return;
          first.hidden=true;
          const show=()=>{second.hidden=false};
          if(mode==='delayed')setTimeout(show,180);else show();
          if(mode==='replaced-panel')second.replaceWith(second.cloneNode(true));
          if(mode==='replaced-tab')b.replaceWith(b.cloneNode(true));
          if(mode==='changed-label')b.innerText='Other';
          if(mode==='retarget'){second.id='other';b.setAttribute('aria-controls','other')}
          if(mode==='flash-panel')setTimeout(()=>{second.hidden=true},40);
        });
        button.addEventListener('click',()=>{
          if(mode==='delayed'){setTimeout(()=>{output.innerText='Saved'},220);return}
          output.innerText=mode==='wrong-status'?'Not saved':'Saved';
          if(mode==='flash-status')setTimeout(()=>{output.innerText='Ready'},35);
          if(mode==='hidden-status')output.hidden=true;
          if(mode==='covered-status')cover(output);
          if(mode==='duplicate-status')main.append(output.cloneNode(true));
        });
        </script>"""
        page.route(url, lambda r: r.fulfill(content_type='text/html', body=html), times=1)
        page.goto(url)
        row = ask(agent, page, instruction, explore=case!='host-off', mode='preview' if case=='preview' else 'execute',
                  grant=case!='approval', dry=case=='dry', steps=1 if case=='step-limit' else 12)
        events = page.evaluate('events')
        assert events == ['panel']*panels+['target']*targets, (case, events, row)
        assert (row['status']=='SUCCESS') == success, (case, events, row)
        if case=='preview':
            assert row['preview'] and not row['targetVisible']
        if case=='approval':
            assert row['status']=='ACTION_REQUIRED'
        if (targets and instruction in (chinese, goal)) or case=='local-status':
            assert row['receipt']['status_verified'] == success
        record(args, dict(case=case, events=events, **row))
    print('Browser state controls passed',len(cases))


def faults(args, stack):
    """Intercept only CDP timing and replies. Assertions use actual page events."""
    pw = stack.enter_context(sync_playwright())
    browser = pw.chromium.launch(channel='msedge', headless=True)
    stack.callback(browser.close)
    context = browser.new_context(viewport={'width': 500, 'height': 320}, device_scale_factor=2)
    context.route('**/*', lambda r: r.abort())
    page = context.new_page()
    cdp = context.new_cdp_session(page)
    agent = start(stack, 'browserGoal.mjs', args.dist)
    assert receive(agent)['ready']
    goal = 'Switch between the tabs to find and click on the button "Save", then verify status "Saved".'
    html = """<!doctype html><style>button{width:100px;height:35px}</style>
      <div role=tablist>
        <button id=first role=tab aria-selected=true aria-controls=one>Home</button>
        <button id=second role=tab aria-selected=false aria-controls=two>Account</button>
      </div>
      <div role=tabpanel id=one>Home</div>
      <div role=tabpanel id=two hidden><button id=save>Save</button></div>
      <div role=status id=out>Ready</div>
      <script>
      window.audit=[];
      window.addEventListener('click',e=>audit.push(e.target.id),true);
      second.onclick=()=>{
        first.setAttribute('aria-selected','false'); second.setAttribute('aria-selected','true');
        one.hidden=true; two.hidden=false;
      };
      save.onclick=()=>{out.innerText='Saved'};
      </script>"""
    changes = {
        'nav-controller': (1, 'second.replaceWith(second.cloneNode(true))'),
        'nav-panel': (1, 'two.replaceWith(two.cloneNode(true))'),
        'new-match': (1, 'one.innerHTML="<button>Save</button>"'),
        'final-controller': (2, 'second.replaceWith(second.cloneNode(true))'),
        'final-panel': (2, 'two.replaceWith(two.cloneNode(true))'),
        'final-node': (2, 'save.replaceWith(save.cloneNode(true))'),
        'retarget': (2, 'two.id="other";second.setAttribute("aria-controls","other")'),
        'selection': (2, 'first.setAttribute("aria-selected","true")'),
        'stale-status': (2, 'out.innerText="Saved"'),
        'final-url': (2, 'history.replaceState(null,"","#changed")'),
    }
    cases = ['baseline', *changes, 'handler', 'lost-nav', 'lost-target', 'lost-confirmation']
    for case in cases:
        url = 'https://example.invalid/transition/' + case
        page.route(url, lambda r: r.fulfill(content_type='text/html', body=html), times=1)
        page.goto(url)
        send(agent, dict(goal=goal, page=page.url, explore=True, grant=True))
        commits = listeners = releases = 0
        injected = False
        pixels_equal = None
        for _ in range(240):
            msg = receive(agent)
            method = msg['method']
            if method == 'result':
                break
            params = msg.get('params', {})
            fn = params.get('functionDeclaration', '')
            commit = method=='Runtime.callFunctionOn' and 'this.commit(' in fn
            commits += int(commit)
            releases += int(method=='Runtime.releaseObjectGroup')
            listeners += int(method=='DOMDebugger.getEventListeners')
            mutation = None
            if commit and case in changes and commits==changes[case][0]:
                mutation = changes[case][1]
            if method=='DOMDebugger.getEventListeners' and listeners==4 and case=='handler':
                mutation = 'save.onclick=()=>{}'
            if mutation:
                assert not injected
                old = page.screenshot()
                page.evaluate('()=>{'+mutation+'}')
                pixels_equal = old == page.screenshot()
                if case not in ('stale-status','new-match'):
                    assert pixels_equal, case
                injected = True
            data = cdp.send(method, params)
            lost = ((commit and case=='lost-nav' and commits==1) or
                    (commit and case=='lost-target' and commits==2) or
                    (case=='lost-confirmation' and 'this.confirm()' in fn and data['result'].get('value') is True))
            if lost:
                assert not injected
                injected = True
                send(agent, {'error':True})
            else:
                send(agent, {'value':data})
        else:
            raise RuntimeError('exceeded CDP request budget')
        events = page.evaluate('audit')
        expected = (['second','save'] if case in ('baseline','lost-target') else
                    [] if case in ('nav-controller','nav-panel','new-match') else ['second'])
        assert releases==1 and injected==(case!='baseline'), (case, msg)
        assert events==expected and commits<=2, (case, events, msg)
        receipt = msg['receipt']
        assert (msg['status']=='SUCCESS') == (case=='baseline')
        assert receipt['status_verified'] == (case=='baseline')
        assert receipt['event'] == ('observed' if case=='baseline' else 'uncertain' if case=='lost-target' else 'not_sent')
        if case=='lost-nav':
            assert receipt['navigation'][0]['event']=='uncertain'
        record(args, dict(case=case, injected=injected, pixels_equal=pixels_equal, attempts=commits,
                          events=events, releases=releases, status=msg['status'], receipt=receipt))
    agent.stdin.close()
    assert agent.wait(timeout=12)==0
    print('Verified transitions', len(cases))


def depth(args, agent, page):
    """Same eight headings, identical final update, different user constraints."""
    named = 'In the section "Part 8", click button "Save", then verify status "Saved".'
    find = 'Expand the sections to find and click on the button "Save", then verify status "Saved".'
    for case, size, goal, steps, expected, completed in [
        ('discover',8,find,12,list(range(1,9)),True),
        ('scoped',8,named,12,[8],True),
        ('budget',8,find,3,[1,2,3],False),
        ('oversized',9,find,12,[],False),
        ('competing',8,named,12,[8],True),
        ('dynamic',8,find,12,[1,2,3],True),
        ('overlap',8,find,12,[1,2,3],False),
    ]:
        url = 'https://example.invalid/accordion/'+case
        heads = ''.join(f'<h3><button aria-expanded="false" aria-controls="p{i}" id="h{i}">Part {i}</button></h3>'
            f'<div id="p{i}" role="region" aria-labelledby="h{i}" hidden>Open</div>' for i in range(1,size+1))
        html = '<!doctype html><style>h3{margin:0}button{height:23px;width:100px}</style><main>'+heads+'</main>'
        html += """<div role="status" id="statusbox">Ready</div><script>
          const state=location.pathname.split('/').pop(), heads=[...document.querySelectorAll('h3 button')];
          const body=h=>document.getElementById(h.getAttribute('aria-controls'));
          window.events=[];
          function load(h) {
            const item=document.createElement('button');
            item.innerText='Save';
            item.onclick=()=>{
              events.push('save-'+h.id);
              setTimeout(()=>{document.getElementById('statusbox').innerText='Saved'},130);
            };
            body(h).replaceChildren(item);
          }
          if (state==='competing')load(heads[0]);
          for (const h of heads) h.onclick=()=>{
            events.push(Number(h.id.slice(1)));
            for (const other of heads) {
              other.setAttribute('aria-expanded',String(h===other));body(other).hidden=h!==other;
            }
            const panel=body(h);
            panel.setAttribute('aria-busy','true');
            setTimeout(()=>{
              if (h===heads[7] || h===heads[2] && state==='dynamic')load(h);
              if (h===heads[2] && state==='overlap') {
                load(h);
                panel.append(panel.firstChild.cloneNode(true));
              }
              panel.removeAttribute('aria-busy');
            },70);
          };
        </script>"""
        page.route(url, lambda r: r.fulfill(content_type='text/html',body=html), times=1)
        page.goto(url)
        row = ask(agent, page, goal, steps=steps)
        events = page.evaluate('events')
        assert events == expected+(['save-h'+str(expected[-1])] if completed else []), (case,events,row)
        assert completed == (row['status']=='SUCCESS'), (case,row)
        if expected:
            assert [step['index']+1 for step in row['receipt']['navigation'] if step['verified']]==expected
            assert row['receipt']['status_verified']==completed
        record(args, dict(case=case,events=events,**row))
    print('Depth and scope cases passed',7)


def audit(args):
    """Audit recorded traces offline, preserving all trials including failures."""
    files = {}
    def load(name):
        raw = (args.root / (name+'.jsonl')).read_bytes()
        files[name] = digest(raw.replace(b'\r\n', b'\n'))
        rows = [json.loads(line) for line in raw.splitlines()]
        assert rows
        return rows

    def totals(rows):
        elapsed = sorted(row['elapsed_ms'] for row in rows)
        return dict(n=len(rows), raw_reward_one=sum(r['done'] and r['reward']==1 for r in rows),
            target_completed=sum(r['completed'] for r in rows), reported_success=sum(r['status']=='SUCCESS' for r in rows),
            target_events=sum(r['target_events'] for r in rows), switches=sum(len(r['panels']) for r in rows),
            switched_tasks=sum(bool(r['panels']) for r in rows),
            switched_target_completed=sum(bool(r['panels']) and r['completed'] for r in rows),
            max_events=max(len(r['panels'])+r['target_events'] for r in rows),
            p50_ms=elapsed[(len(rows)-1)//2], p95_ms=elapsed[(len(rows)*95-1)//100])

    summary = {}
    trials = {}
    for run in ('previous','direct','paired','independent','missing'):
        rows = load(run)
        by_seed = {(r['task'],r['seed']):r for r in rows}
        seeds = {s for _,s in by_seed}
        assert len(by_seed)==len(rows) and set(by_seed)=={(t,s) for t in TASKS for s in seeds}
        for row in rows:
            assert row['mode'] == ('search' if run in ('paired','independent') else run)
            assert (row['raw_instruction']==row['instruction']) == (run not in ('direct','missing'))
            assert row['target_events'] in (0,1)
            assert row['completed'] == bool(row['target_events'] and row['done'] and row['reward']==1)
            if row['status']=='SUCCESS':
                assert row['completed'] and row['phase']=='achieved'
            if run=='missing':
                assert not row['target_events']
            assert len(set(row['panels'])) == len(row['panels']) <= 8
            receipt = row.get('receipt', {})
            if row['panels']:
                assert [e['index'] for e in receipt['navigation'] if e['event']=='observed'] == row['panels']
            if row['target_events']:
                assert receipt['event']=='observed' and all(s['verified'] for s in receipt.get('navigation',[]))
            if run in ('previous','direct'):
                assert not row['panels']
        trials[run] = by_seed
        summary[run] = dict(overall=totals(rows),
            per_task={t:totals([r for r in rows if r['task']==t]) for t in TASKS})
    base = trials['paired']
    for run in ('previous','direct'):
        assert trials[run].keys() == base.keys()
        for key, row in base.items():
            assert all(trials[run][key][field]==row[field] for field in ('frame','raw_instruction'))
    assert not (base.keys() & trials['independent'].keys())
    assert not ((base.keys() | trials['independent'].keys()) & trials['missing'].keys())
    deltas = Counter((int(trials['direct'][k]['completed']), int(r['completed'])) for k,r in base.items())
    controls_rows = load('controls')
    faults_rows = load('faults')
    for cases in (controls_rows, faults_rows):
        assert len(set(row['case'] for row in cases))==len(cases)
    assert len(controls_rows)==37 and len(faults_rows)==15
    for row in controls_rows:
        if row.get('preview'):
            assert not row['events']
        if row['status']=='SUCCESS' and not row.get('preview'):
            assert row['events'].count('target')==1 and row['receipt'].get('status_verified',True)
        assert 'other' not in row['events']
    for row in faults_rows:
        assert row['attempts']<=2 and row['releases']==1
        assert row['injected']==(row['status']!='SUCCESS')
        if row['pixels_equal']:
            assert 'save' not in row['events']
    result = dict(experiments=summary,
        paired_changes=dict(gained=deltas[0,1], lost=deltas[1,0], both_success=deltas[1,1], both_failed=deltas[0,0]),
        controls=len(controls_rows), transitions=len(faults_rows),
        changed_with_identical_pixels=sum(bool(row['pixels_equal']) for row in faults_rows),
        data_sha256_lf=files)
    print(json.dumps(result, indent=2), file=args.output)
    print('Audited',sum(map(len,trials.values())), 'episodes and',len(controls_rows)+len(faults_rows),'controls')


def record(args, row):
    print(json.dumps(row, separators=(',', ':')), file=args.output, flush=True)


def run(args):
    with ExitStack() as stack:
        if args.mode == 'faults':
            return faults(args, stack)
        agent, page = host(stack, args.dist)
        if args.mode == 'depth':
            depth(args, agent, page)
        elif args.mode == 'controls':
            controls(args, agent, page)
        else:
            for task in args.task or TASKS:
                stats = Counter()
                for seed in range(args.start, args.start+args.count):
                    row = episode(args, agent, page, task, seed)
                    record(args, row)
                    stats['episodes'] += 1
                    stats['completed'] += int(row['completed'])
                    stats['panel_events'] += len(row['panels'])
                    stats['target_events'] += row['target_events']
                    stats['reported_success'] += int(row['status']=='SUCCESS')
                print(task, args.mode, dict(stats), flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=12) == 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('dist', type=Path, nargs='?')
    parser.add_argument('--output', type=argparse.FileType('x', encoding='utf-8'), required=True)
    parser.add_argument('--mode', choices=['previous', 'direct', 'search', 'missing', 'controls', 'faults', 'depth', 'audit'], default='search')
    parser.add_argument('--task', action='append', choices=TASKS)
    parser.add_argument('--frames', type=Path, help='Optional local directory for raw synthetic task crops by SHA256')
    parser.add_argument('--start', type=int, default=9700)
    parser.add_argument('--count', type=int, default=16)
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run with assertions enabled')
    if args.mode == 'audit':
        audit(args)
    elif not args.dist:
        parser.error('Specify the unpacked dist directory')
    else:
        run(args)

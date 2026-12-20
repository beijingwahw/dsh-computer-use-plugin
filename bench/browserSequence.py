"""Paired test-mode MiniWoB++ and fault controls. The host only sees the literal
instruction, pinned page and execution options. The observer is read-only.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import re
import time

from browserPanels import digest, host, send, receive


def observe(page):
    page.evaluate("""() => {
      window.observed = [];
      window.addEventListener('click', e => {
        observed.push([e.target.innerText, performance.now(), e.isTrusted]);
      }, true);
    }""")


def run(agent, page, goal, labels, **options):
    request = dict(sequence=True, grant=True, page=page.url, goal=goal)
    request.update(options)
    start = time.perf_counter()
    send(agent, request)
    result = receive(agent)
    assert result['method'] == 'result'
    row = {k: result[k] for k in ('status', 'phase', 'preview', 'receipt', 'steps', 'pending', 'wait', 'required') if k in result}
    events = page.evaluate('observed')
    assert [e[0] for e in events] == labels[:len(events)], (events, labels)
    assert not any(e[2] for e in events)
    intervals = [round(b[1]-a[1], 2) for a, b in zip(events, events[1:])]
    row.update(instruction=digest(goal.encode()), elapsed_ms=round(1000*(time.perf_counter()-start)),
               events=len(events), intervals=intervals)
    receipt = row.get('receipt', {})
    seq = receipt.get('sequence', {})
    if events or seq:
        assert seq['requested'] == len(labels) and seq['observed'] == len(events), row
        entries = [e for e in seq['entries'] if e['event'] == 'observed']
        assert [e['index'] for e in entries] == list(range(len(events)))
        assert not any('interval_ms' in entry for entry in entries[:1])
        row['clock_diffs_ms'] = [round(e['interval_ms']-dt, 2) for e, dt in zip(entries[1:], intervals)]
        if not request.get('plan'):
            assert not receipt['downstream_verified']
    if result['status'] == 'SUCCESS' and not result.get('preview'):
        assert seq['terminal_verified'] and receipt['event'] == 'observed'
        assert len(events) == len(labels)
        assert [e['next_bound'] for e in seq['entries']] == [True]*(len(events)-1)+[False]
    return row


def episode(args, agent, page, task, seed):
    page.goto((args.root/(task+'.html')).resolve().as_uri())
    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}", seed)
    page.wait_for_function('WOB_TASK_READY===true', timeout=3000)
    raw = page.evaluate('core.getUtterance()')
    # Keep the original benchmark and instruction intact, hash the task area
    # independently of the changing countdown outside it.
    frame = page.screenshot(clip=dict(x=0, y=50, width=160, height=160), animations='disabled')
    assert not page.evaluate("WOB_DONE_GLOBAL || scrollX || scrollY")
    observe(page)
    row = run(agent, page, raw, ['ONE', 'TWO'])
    done, reward = page.evaluate('[WOB_DONE_GLOBAL, WOB_RAW_REWARD_GLOBAL]')
    delay = re.search(r'wait (\d+) seconds?', raw)
    row.update(task=task, seed=seed, frame=digest(frame), done=done, reward=reward,
               full_reward=bool(done and reward == 1), delay_ms=1000*int(delay[1]) if delay else 0)
    if row['intervals']:
        row['overshoot_ms'] = round(row['intervals'][0] - row['delay_ms'], 2)
        assert row['overshoot_ms'] >= -2 and done
    if not row['events']:
        # Diagnose unattempted trials only after the host has finished.
        # These probes cannot influence host choices or reveal task state.
        row['hit_counts'] = page.evaluate("""Array.from(document.querySelectorAll('button')).map(el=>{
          const {x,y,width:w,height:h}=el.getBoundingClientRect();
          return [[0,0],[2,0],[-2,0],[0,2],[0,-2]].filter(([i,j])=>
            el.contains(document.elementFromPoint(x+w/2+i,y+h/2+j))).length;
        })""")
    return row


def controls(agent, page):
    # Distinct failure modes with expected event counts, including partial
    # writes. All mutations come from the test page, outside the action host.
    demo = Path(__file__).resolve().parents[1]/'docs/browser-sequence-demo.html'
    page.goto(demo.as_uri())
    page.set_viewport_size(dict(width=1040, height=780))
    observe(page)
    goal = '点击「生成预览」按钮，等到「核对结果」按钮出现后点击它，等到「完成」按钮出现后点击它，然后确认状态「已完成」'
    row = run(agent, page, goal, ['生成预览', '核对结果', '完成'])
    assert row['status'] == 'SUCCESS' and row['receipt']['status_verified'], row
    assert page.get_by_role('status').inner_text() == '已完成'
    yield dict(row, test='demo')
    page.set_viewport_size(dict(width=500, height=320))
    base = 'Click button "Open", then click button "Finish"'
    after = 'Click button "Open", then wait for button "Finish" to appear and click it'
    status = ', then verify status "Done".'
    third = 'Click button "Open", then click button "Review", then wait for button "Finish" to appear and click it'
    timed = 'Click button "Open", wait 1 second, then click button "Finish"'
    cases = [
        ('preview', after, 0, True, dict(mode='preview')),
        ('not-enabled', base, 0, False, dict(sequence=False)),
        ('no-grant', base, 0, False, dict(grant=False)),
        ('dry', base, 0, False, dict(dry=True)),
        ('step-limit', base, 0, False, dict(steps=1)),
        ('absent', base, 0, False, {}),
        ('disabled', base, 0, False, {}),
        ('ambiguous', base, 0, False, {}),
        ('form', base, 0, False, {}),
        ('covered', base, 0, False, {}),
        ('stale-status', base+status, 0, False, {}),
        ('preexisting-reveal', after, 0, False, {}),
        ('normal', base+status, 2, True, {}),
        ('late-status', base+status, 2, True, {}),
        ('wrong-status', base+status, 2, False, {}),
        ('duplicate-status', base+status, 2, False, {}),
        ('early-status', after+status, 1, False, {}),
        ('appears', after+status, 2, True, {}),
        ('never', after, 1, False, {}),
        ('duplicate-reveal', after, 1, False, {}),
        ('reuse', after, 1, False, {}),
        ('before-turn', third, 1, False, {}),
        ('mixed', third+status, 3, True, {}),
        ('replacement', base, 1, False, {}),
        ('retarget', base, 1, False, {}),
        ('handler-change', base, 1, False, {}),
        ('reflow', base, 1, False, {}),
        ('navigate', base, 1, False, {}),
        ('busy', base, 1, False, {}),
        ('during-wait', timed, 1, False, {}),
        ('delayed', timed+status, 2, True, {}),
        ('constant-frame', ', then '.join('click button K'+str(i) for i in range(8)), 8, True, {}),
    ]
    for case, instruction, count, ok, opts in cases:
        # A new navigation also clears the window event listeners.
        page.goto(demo.as_uri())
        page.set_content('<button id="a">Open</button><button id="m">Review</button>'
                         '<button id="b">Finish</button><p role="status">Waiting</p>')
        labels = ['Open', 'Finish']
        if instruction.startswith(third):
            labels.insert(1, 'Review')
        if case == 'constant-frame':
            labels = ['K'+str(i) for i in range(8)]
            page.set_content(''.join('<button>'+label+'</button>' for label in labels))
        else:
            page.evaluate("""test=>{
              const [a,m,b] = document.querySelectorAll('button'), s=document.querySelector('p');
              const dup = el => el.after(el.cloneNode(true));
              b.hidden = ['absent','preview','appears','never','early-status','duplicate-reveal','reuse','before-turn','mixed'].includes(test);
              if(test==='stale-status') s.textContent='Done';
              if(test==='ambiguous') dup(b);
              if(test==='disabled') b.disabled=true;
              if(test==='form') { const f=document.createElement('form'); s.after(f); f.append(b); }
              if(test==='covered') {
                const r=b.getBoundingClientRect(), mask=document.createElement('div');
                mask.style.cssText='position:fixed;background:white;width:80px;height:30px;left:'+r.x+'px;top:'+r.y+'px';
                s.after(mask);
              }
              a.onclick=()=>{
                if(test==='navigate') location.hash='elsewhere';
                if(test==='replacement') b.replaceWith(b.cloneNode(true));
                if(test==='retarget') b.name='new';
                if(test==='handler-change') b.onclick=()=>{s.textContent='Changed'};
                if(test==='reflow') b.style.marginLeft='10px';
                if(test==='busy') b.setAttribute('aria-busy','true');
                if(test==='reuse') a.textContent='Finish';
                if(test==='during-wait') setTimeout(()=>b.replaceWith(b.cloneNode(true)),510);
                if(test==='early-status') {
                  s.textContent='Done';
                  setTimeout(()=>{s.textContent='Waiting'; b.hidden=false;},350);
                }
                if(test==='appears') setTimeout(()=>b.hidden=false,320);
                if(test==='duplicate-reveal') {b.hidden=false; dup(b);}
                if(test==='before-turn') b.hidden=false;
              };
              m.onclick=()=>{if(test==='mixed') setTimeout(()=>b.hidden=false,160);};
              b.onclick=()=>{
                if(test==='late-status') setTimeout(()=>s.textContent='Done',350);
                else s.textContent=test==='wrong-status'?'Wrong':'Done';
                if(test==='duplicate-status') dup(s);
              };
            }""", case)
        observe(page)
        row = run(agent, page, instruction, labels, **opts)
        assert (row['status'] == 'SUCCESS') == ok and row['events'] == count, (case, row)
        if case == 'preview':
            assert row['preview'] and row['required'] == 2 and row['pending'] == [1]
        if case == 'delayed':
            assert row['intervals'][0] >= 999
        if ok and instruction.endswith(status):
            assert row['receipt']['status_verified'] and page.get_by_role('status').inner_text() == 'Done'
        yield dict(row, test=case)


def layouts(agent, page):
    """Paired benign and conflicting sequences with shuffled controls, near-name
    distractors, inline text, independent reveal delays and no shared target order.
    """
    import random
    demo = Path(__file__).resolve().parents[1]/'docs/browser-sequence-demo.html'
    page.set_viewport_size(dict(width=720, height=500))
    for seed in range(41400, 41428):
        rng = random.Random(seed)
        zh = seed % 2 == 0
        size = 2 + seed % 7
        names = (['筛选', '排序', '暂存', '核对', '生成预览', '切换视图', '完成', '更新', '汇总', '校验'] if zh else
                 ['Filters', 'Sort', 'Keep draft', 'Review', 'Show preview', 'Switch view', 'Finish', 'Refresh', 'Totals', 'Check'])
        labels = rng.sample(names, size)
        slots = rng.sample(range(12), 12)
        reveal = sorted(rng.sample(range(1, size), rng.randint(1, size-1)))
        delays = [rng.randint(120, 460) if i in reveal else 0 for i in range(size)]
        bad_at = rng.choice(reveal)
        text = []
        for i, label in enumerate(labels):
            if zh:
                text.append(f'等到「{label}」按钮出现后点击它' if i in reveal else f'点击「{label}」按钮')
            else:
                text.append(f'wait for button "{label}" to appear and click it' if i in reveal else f'click button "{label}"')
        goal = ('，然后'.join(text)+'，然后确认状态「已完成」' if zh else
                ', then '.join(text)+', then verify status "Done".')
        reference = None
        for conflict in (False, True):
            page.goto(demo.as_uri())
            page.set_content('<style>button{position:absolute;width:146px;height:42px}p{margin-top:350px}</style>'
                             '<p role="status">Waiting</p>')
            page.evaluate("""({slots,labels,delays,bad,done})=>{
              const place=(el,n)=>{
                el.style.left=(16+165*(n%4))+'px';
                el.style.top=(16+88*Math.floor(n/4))+'px';
              };
              const mount=i=>{
                const el=document.createElement('button');
                const span=document.createElement('span');
                span.textContent=labels[i];
                el.append(span);
                place(el,slots[i]);
                document.body.append(el);
                if(i===bad){
                  const clone=el.cloneNode(true);
                  clone.style.top=(parseInt(el.style.top)+44)+'px';
                  document.body.append(clone);
                }
                el.onclick=()=>{
                  if (i+1===labels.length) document.querySelector('p').textContent=done;
                  else if (delays[i+1]) setTimeout(()=>mount(i+1),delays[i+1]);
                };
              };
              for(let i=labels.length-1;i>=0;i--) if(!delays[i]) mount(i);
              for(let i=labels.length;i<slots.length;i++){
                const extra=document.createElement('button');
                extra.textContent=labels[i%labels.length]+' '+i;
                place(extra,slots[i]);
                document.body.append(extra);
              }
            }""", dict(slots=slots, labels=labels, delays=delays, bad=bad_at if conflict else -1,
                        done='已完成' if zh else 'Done'))
            observe(page)
            frame = digest(page.screenshot())
            if not conflict:
                reference = frame
            assert reference == frame
            row = run(agent, page, goal, labels)
            expected = bad_at if conflict else size
            assert row['events'] == expected and (row['status'] == 'SUCCESS') != conflict, (seed, conflict, row)
            assert row['receipt']['status_verified'] != conflict
            yield dict(row, seed=seed, language='zh' if zh else 'en', length=size, frame=frame,
                       conflict_at=bad_at if conflict else None, reveals=reveal, delays=delays)


def transactions(stack, args):
    """Same local HTTP service, task and initial render, with or without
    independent host readback. Only the test server can write the database.
    """
    import sqlite3
    import tempfile
    from playwright.sync_api import sync_playwright
    from browserState import App, encode
    from pointReviewBrowser import start

    class SequenceApp(App):
        def on_open(self):
            if self.case == 'wait-race':
                self.schedule(.55, dict(self.initial, audit='concurrent'))
            super().on_open()

    root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-orders-')))
    app = SequenceApp(root, stack)
    pw = stack.enter_context(sync_playwright())
    profile = root/'profile'
    context = pw.chromium.launch_persistent_context(profile, channel='msedge', headless=True,
        viewport=dict(width=560, height=360), device_scale_factor=1,
        args=['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
              '--disable-background-networking', '--no-first-run'])
    stack.callback(context.close)
    page = context.pages[0]
    port = int((profile/'DevToolsActivePort').read_text().splitlines()[0])
    target = context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    print('Chromium', context.browser.version, 'SQLite', sqlite3.sqlite_version, flush=True)
    html = """<!doctype html><style>button{width:120px;height:32px}#review{position:absolute;top:62px;left:8px}</style>
        <button id="preview">Preview</button><button id="save">Save</button>
        <button id="review" hidden>Review</button><div role="status" id="banner">Ready</div>
        <script>
        const check=document.querySelector('#review');
        let reviewed=false;
        document.querySelector('#preview').onclick=()=>setTimeout(()=>check.hidden=false,180);
        check.onclick=async()=>{
          const response=await fetch('/open',{method:'POST'});
          reviewed=response.ok;
        };
        document.querySelector('#save').onclick=async()=>{
          if (!reviewed) return;
          const response=await fetch('/save',{method:'POST'});
          document.querySelector('#banner').textContent=await response.text();
        };
        </script>"""
    # Local POSTs must be serviced even while the scoring process blocks on
    # stdio. Only intercept the top-level fixture, with origin isolation by CSP.
    page.route(app.page, lambda r: r.fulfill(body=html, content_type='text/html', headers={
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    goal = ('Click button "Preview", then wait for button "Review" to appear and click it, '
            'wait 1 second, then click button "Save", then verify status "Saved".')
    cases = ['normal', 'reformat', 'delayed', 'replica-delay', 'no-write', 'wrong-record', 'partial',
             'collateral', 'rollback', 'already-done', 'wrong-owner', 'concurrent', 'wait-race',
             'changed-plan', 'stale-export', 'false-export', 'ui-missing']
    for arm in ['page', 'both']:
        agent = start(stack, 'browserGoal.mjs', args.dist, port, target, *([app.database] if arm == 'both' else []))
        assert receive(agent)['ready']
        for case in cases:
            command = app.reset(case, 41310, arm)
            options = dict(privateMarker=app.marker)
            if arm == 'both':
                plan = dict(json.loads(command['plan']), goal=goal)
                app.binding.write_text(encode(dict(plan, stateFile=str(app.storage))), encoding='utf8')
                options.update(binding=str(app.binding), plan=encode(plan))
            page.goto(app.page)
            frame = digest(page.screenshot())
            observe(page)
            row = run(agent, page, goal, ['Preview', 'Review', 'Save'], **options)
            app.drain()
            with app.mutex:
                oracle = sqlite3.connect(app.database.as_uri()+'?mode=ro', uri=True)
                try:
                    actual = json.loads(oracle.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                finally:
                    oracle.close()
                export = json.loads(app.storage.read_bytes())
                requests = list(app.requests)
            assert not app.errors and requests == ['/open','/save'][:max(0,row['events']-1)], (case, row, requests)
            message = page.get_by_role('status').inner_text()
            issued = '/save' in requests
            assert (message == 'Saved') == (issued and case != 'ui-missing')
            valid = case not in {'already-done','wrong-owner','wait-race','concurrent','changed-plan'}
            exact = valid and issued and actual == app.expected
            supported = exact and message == 'Saved' and export == app.expected
            receipt = row.get('receipt', {})
            success = row['status'] == 'SUCCESS'
            if arm == 'both':
                assert success == supported, (case, row, actual == app.expected, export == app.expected)
                if success:
                    assert receipt['downstream_verified'] and receipt['status_verified']
                if not valid:
                    assert not issued
            else:
                assert success == (message == 'Saved') and not receipt.get('downstream_verified')
            yield dict(row, arm=arm, case=case, frame=frame, saved_message=message == 'Saved',
                       save_requests=requests.count('/save'), valid=valid, exact=exact,
                       database_matches=actual == app.expected, export_matches=export == app.expected,
                       supported=supported)
        agent.stdin.close()
        assert agent.wait(timeout=10) == 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, help='MiniWoB++ html/miniwob directory')
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--controls', action='store_true')
    mode.add_argument('--layouts', action='store_true')
    mode.add_argument('--transactions', action='store_true')
    args = parser.parse_args()
    if not (args.controls or args.root or args.layouts or args.transactions):
        parser.error('supply --root, --transactions, --layouts or --controls')
    with ExitStack() as stack, args.out.open('x', encoding='utf-8', newline='\n') as out:
        if args.transactions:
            for row in transactions(stack, args):
                print(json.dumps(row, separators=(',',':')), file=out, flush=True)
            return
        agent, page = host(stack, args.dist)
        rows = controls(agent, page) if args.controls else layouts(agent, page) if args.layouts else (
            episode(args, agent, page, task, seed)
            for task, seeds in [('click-button-sequence', range(41200,41240)), ('button-delay', range(41260,41284))]
            for seed in seeds)
        stats = Counter()
        for row in rows:
            stats[row.get('task', 'control'), row['status'], row.get('full_reward')] += 1
            print(json.dumps(row, ensure_ascii=False, separators=(',',':')), file=out, flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=10) == 0
        print(stats)


if __name__ == '__main__':
    main()

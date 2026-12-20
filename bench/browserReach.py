"""Read browser receipts without sharing evaluator state. Reopen each successful
local fixture and replay the recorded CSS coordinates via Chromium mouse input.
No desktop input, model inference, external requests or user pages.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import re
import time

from browserPanels import digest, host, send, receive


PUBLIC = (
    ('original', 'click-button-sequence', range(41200, 41240)),
    ('original', 'button-delay', range(41260, 41284)),
    ('fresh', 'click-button-sequence', range(42000, 42128)),
    ('fresh', 'button-delay', range(42140, 42164)),
    ('single', 'click-button', range(42190, 42238)),
)


def snapshot(page):
    return digest(page.screenshot(clip=dict(x=0, y=50, width=160, height=160), animations='disabled'))


def listen(page):
    page.evaluate("""()=>{
      window.eventsSeen=[];
      window.addEventListener('click',e=>{
        const el=e.target.closest('button');
        eventsSeen.push([el?.innerText??null,performance.now(),e.isTrusted,e.clientX,e.clientY]);
      },true);
    }""")


def open_task(root, page, task, seed):
    page.goto((root/(task+'.html')).resolve().as_uri())
    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}", seed)
    page.wait_for_function('WOB_TASK_READY===true', timeout=3000)
    raw = page.evaluate('core.getUtterance()')
    frame = snapshot(page)
    assert not page.evaluate('WOB_DONE_GLOBAL || scrollX || scrollY')
    listen(page)
    return raw, frame


def ask(agent, page, goal, reach, **options):
    command = dict(goal=goal, page=page.url, reach=reach, sequence=True, grant=True)
    command.update(options)
    started = time.perf_counter()
    send(agent, command)
    reply = receive(agent)
    assert reply['method'] == 'result'
    row = dict(elapsed_ms=round(1000*(time.perf_counter()-started)),
               instruction=digest(goal.encode()), status=reply['status'])
    for k in ['phase','preview','point','receipt']:
        if k in reply:
            row[k] = reply[k]
    return row


def points(row):
    receipt = row['receipt']
    if 'sequence' in receipt:
        return [x['point'] for x in receipt['sequence']['entries']]
    return [receipt['point']]


def score(page, labels, trusted):
    done, reward, events = page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL,eventsSeen]')
    assert all(x[2] == trusted for x in events)
    return dict(done=done, reward=reward, full=bool(done and reward == 1),
                events=len(events), order=[x[0] for x in events] == labels[:len(events)],
                dt=round(events[1][1]-events[0][1], 1) if len(events)==2 else None)


def replay(page, targets, delay):
    for i, p in enumerate(targets):
        assert page.viewport_size == {k:p[k] for k in ['width','height']}
        if i and delay:
            left = page.evaluate("ms=>eventsSeen.length?eventsSeen[0][1]+ms-performance.now():0", delay)
            if left > 0:
                page.wait_for_timeout(left)
        page.mouse.click(p['x'], p['y'])
    return page.evaluate('eventsSeen')


def public(args, agent, page):
    for split, task, seeds in PUBLIC:
        for seed in seeds:
            raw, frame = open_task(args.root, page, task, seed)
            labels = [raw.split('"')[1]] if split=='single' else ['ONE','TWO']
            delay = re.search(r'wait (\d+) seconds?', raw)
            row = ask(agent, page, raw, args.reach)
            row.update(task=task, seed=seed, split=split, frame=frame, **score(page, labels, False))
            assert row['order'], row
            if args.reach and row['status']=='SUCCESS':
                targets = points(row)
                assert len(targets) == len(labels)
                again, image = open_task(args.root, page, task, seed)
                assert frame == image and raw == again
                events = replay(page, targets, int(delay[1])*1000 if delay else 0)
                control = score(page, labels, True)
                control['same_xy'] = [v[3:] for v in events] == [[p['x'],p['y']] for p in targets]
                row.update(replay=control)
            yield row


def interventions(agent, page):
    # Immediate, pending, and mid-sequence conflicts. The second button is
    # initially on top of part of the first. All positions are CSS pixels.
    example = Path(__file__).resolve().parents[1]/'docs/browser-sequence-demo.html'
    goal = 'Click button Alpha, then click button Beta.'
    timed = 'Click button Alpha, wait 1 second, then click button Beta.'
    single = 'Click button "Alpha".'
    cases = [
        ('exposed', goal, 2, True), ('preview', goal, 0, True),
        ('no-grant', goal, 0, False), ('disabled-option', goal, 0, False),
        ('unrequested', single, 0, False), ('full', goal, 0, False),
        ('sliver', goal, 0, False), ('other-parent', goal, 0, False),
        ('hidden-layer', goal, 0, False), ('unknown', goal, 0, False),
        ('disabled', goal, 0, False), ('wrong-name', goal, 0, False),
        ('aria-text', goal, 0, False), ('busy', goal, 0, False),
        ('modal', goal, 0, False), ('passthrough', single, 0, False),
        ('corner', single, 0, False), ('future-mask', goal, 0, False),
        ('third-peer', goal, 0, False), ('duplicate', goal, 0, False),
        ('reverse', 'Click button Beta, then click button Alpha.', 2, True),
        ('peer-changed', 'Click button Beta, then click button Alpha.', 1, False),
        ('replace', goal, 1, False), ('apply-mask', timed, 1, False),
        ('reflow', timed, 1, False), ('late-aria', timed, 1, False),
        ('nested', goal, 2, True), ('single', single, 1, True),
        ('reveal', 'Click button Alpha, then wait for button "Beta" to appear and click it.', 2, True),
        ('revealed-duplicate', 'Click button Alpha, then wait for button "Beta" to appear and click it.', 1, False),
    ]
    def load(case):
        page.goto(example.as_uri())
        page.set_content("""<style>button{position:absolute;top:48px;left:36px;width:100px;height:48px}
          #b{left:68px}i{position:absolute;background:silver}</style>
          <button id="a">Alpha</button><button id="b">Beta</button>""")
        page.evaluate("""test=>{
          const [a,b]=document.querySelectorAll('button');
          const mask=(x,y,w,h,pass=true)=>{
            const layer=document.createElement('i');
            layer.style.cssText='left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+h+'px;'+(pass?'pointer-events:none':'');
            document.body.append(layer);
            return layer;
          };
          if(['single','passthrough','corner','future-mask','reveal','revealed-duplicate'].includes(test)) b.style.left='165px';
          if(test==='full') b.style.left='36px';
          if(test==='sliver') b.style.left='41px';
          if(test==='other-parent') {const d=document.createElement('div'); b.after(d);d.append(b);}
          if(test==='hidden-layer') b.before(mask(70,48,40,48,false));
          if(test==='unknown') mask(40,48,60,48,false);
          if(test==='disabled') b.disabled=true;
          if(test==='busy') a.setAttribute('aria-busy','true');
          if(test==='wrong-name') a.setAttribute('aria-label','Elsewhere');
          if(test==='aria-text') a.innerHTML='<span aria-hidden="true">Alpha</span>';
          if(test==='modal') document.body.setAttribute('aria-modal','true');
          if(test==='passthrough') mask(36,48,100,48);
          if(test==='corner') mask(88,74,3,3);
          if(test==='future-mask') mask(165,48,100,48);
          if(test==='third-peer') {const c=b.cloneNode(); c.textContent='Private';b.after(c);}
          if(test==='duplicate') {const c=b.cloneNode(true); c.style.left='250px';b.after(c);}
          if(test==='nested') {a.innerHTML='<span>Alpha</span>';b.innerHTML='<span>Beta</span>';}
          if(test==='peer-changed') b.onclick=()=>b.replaceWith(b.cloneNode(true));
          if(test==='reveal'||test==='revealed-duplicate') b.hidden=true;
          a.onclick=()=>{
            if(test==='replace') b.replaceWith(b.cloneNode(true));
            if(test==='apply-mask') setTimeout(()=>mask(68,48,100,48),440);
            if(test==='reflow') setTimeout(()=>b.style.left='70px',440);
            if(test==='late-aria') setTimeout(()=>b.innerHTML='<span aria-hidden="true">Beta</span>',440);
            if(test==='reveal'||test==='revealed-duplicate') setTimeout(()=>{
              b.hidden=false;
              if(test==='revealed-duplicate'){
                const c=b.cloneNode(true);c.style.left='280px';b.after(c);
              }
            },180);
          };
        }""",case)
        listen(page)

    for case, instruction, count, ok in cases:
        load(case)
        frame = snapshot(page)
        row = ask(agent, page, instruction, case!='disabled-option', grant=case!='no-grant',
                  mode='preview' if case=='preview' else 'execute')
        events = page.evaluate('eventsSeen')
        labels = ['Beta','Alpha'] if instruction.startswith('Click button Beta') else ['Alpha','Beta']
        assert [e[0] for e in events] == labels[:count] and len(events)==count, (case,row,events)
        assert (row['status']=='SUCCESS') == ok and not any(e[2] for e in events), (case,row)
        if case=='preview':
            assert row['preview'] and row['point']['peer']==1
        if ok and count:
            load(case)
            assert frame == snapshot(page)
            actual = replay(page, points(row), 400 if case=='reveal' else 0)
            assert [e[0] for e in actual]==labels[:count] and all(e[2] for e in actual)
            row['pointer_verified'] = True
        yield dict(row, case=case, frame=frame, events=len(events))


def sweep(agent, page):
    """Ablate the host switch at fixed layouts. Measure actions, observer
    events and independent mouse hits at center and four support corners.
    """
    demo = Path(__file__).resolve().parents[1]/'docs/browser-reach-demo.html'
    client = page.context.new_cdp_session(page)
    for width, height, scale in [(390,844,2),(812,680,1.25),(1010,740,1)]:
        page.set_viewport_size(dict(width=width,height=height))
        client.send('Emulation.setDeviceMetricsOverride',dict(
            width=width,height=height,deviceScaleFactor=scale,mobile=False))
        page.goto(demo.as_uri())
        assert page.evaluate('[innerWidth,innerHeight,devicePixelRatio]') == [width,height,scale]
        assert page.evaluate('document.body.scrollWidth <= innerWidth')
        raw = page.locator('.rule span').inner_text()
        labels = page.locator('#buttons button').all_inner_texts()
        listen(page)
        for mode in ('peer','mask','pass'):
            for pct in [0,25,45,55,64,83,92,97,100]:
                def setup():
                    page.mouse.move(0,0)
                    page.evaluate("""([mode,pct])=>{
                      document.querySelector('input[value='+mode+']').checked=true;
                      const s=document.querySelector('#slider');
                      s.value=String(pct);
                      s.dispatchEvent(new Event('input'));
                      window.eventsSeen=[];
                    }""",[mode,pct])
                setup()
                frame = digest(page.screenshot(scale='css'))
                old = ask(agent, page, raw, False, mode='preview')
                preview = ask(agent, page, raw, True, mode='preview')
                assert not page.evaluate('eventsSeen.length')
                actual = ask(agent, page, raw, True)
                events = page.evaluate('eventsSeen')
                expected = pct<=45 or mode=='peer' and pct<=92
                ok = actual['status']=='SUCCESS'
                assert ok==expected and (preview['status']=='SUCCESS')==ok, (width,mode,pct,preview,actual)
                assert [e[0] for e in events]==(labels if ok else []) and not any(e[2] for e in events)
                offsets = []
                if ok:
                    targets = points(actual)
                    assert preview['point']==targets[0]
                    assert actual['receipt']['status_verified']
                    for dx,dy in [(0,0),(-3,-3),(3,-3),(-3,3),(3,3)]:
                        setup()
                        shifted = [dict(p,x=p['x']+dx,y=p['y']+dy) for p in targets]
                        result = replay(page, shifted, 0)
                        assert [e[0] for e in result]==labels and all(e[2] for e in result)
                        assert page.evaluate("document.querySelector('#status').hasAttribute('data-done')")
                        offsets.append([dx,dy])
                yield dict(actual, width=width, height=height, scale=scale, mode=mode, pct=pct,
                           frame=frame, old_preview=old['status'], preview_result=preview['status'],
                           events=len(events), mouse_offsets=offsets)


def diagnose(args, agent, page):
    """Replay disagreements on fresh task pages. Keep original outcomes intact.
    Read geometry only after the driver has completed its independent attempt.
    """
    previous, release = [[json.loads(s) for s in file.read_bytes().splitlines()] for file in args.diagnose]
    keys = [(task,seed) for _,task,seeds in PUBLIC for seed in seeds]
    for rows in (previous,release):
        assert [(r['task'],r['seed']) for r in rows] == keys
    for old, new in zip(previous, release):
        if old['full'] and new['full']:
            continue
        assert old['frame']==new['frame'] and old['instruction']==new['instruction']
        # Repeat regressions and verify one read-only preview for other stops.
        execute = old['full'] and not new['full']
        for trial in range(10 if execute else 1):
            task,seed = new['task'],new['seed']
            goal,frame = open_task(args.root, page, task, seed)
            assert frame==new['frame'] and digest(goal.encode())==new['instruction']
            row = ask(agent,page,goal,True,mode='execute' if execute else 'preview')
            labels = [goal.split('"')[1]] if task=='click-button' else ['ONE','TWO']
            result = score(page,labels,False)
            if not execute:
                assert not result['events']
            geometry = page.evaluate("""labels=>Array.from(document.querySelectorAll('button')).map(el=>{
              const {x,y,width,height}=el.getBoundingClientRect();
              return {x,y,width,height,label_index:labels.indexOf(el.innerText)};
            })""",labels)
            yield dict(row,task=task,seed=seed,frame=frame,execution=execute,trial=trial,
                       geometry=geometry,**result)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path)
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--reach', action='store_true')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--controls', action='store_true')
    mode.add_argument('--sweep', action='store_true')
    mode.add_argument('--diagnose', type=Path, nargs=2, metavar=('PRIOR','RELEASE'))
    args = parser.parse_args()
    if not (args.root or args.controls or args.sweep):
        parser.error('specify --root, --controls or --sweep')
    with ExitStack() as stack, args.out.open('x',encoding='utf-8',newline='\n') as out:
        agent, page = host(stack, args.dist)
        if args.diagnose:
            rows = diagnose(args, agent, page)
        elif args.sweep:
            rows = sweep(agent, page)
        elif args.controls:
            rows = interventions(agent, page)
        else:
            rows = public(args, agent, page)
        stats = Counter()
        for row in rows:
            stats[row.get('split','controls'),row['status'],row.get('full')] += 1
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
        print(stats)


if __name__ == '__main__':
    main()

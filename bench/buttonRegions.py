"""Compare two grounded icon policies, button regions and named controls on fresh test pages."""
import argparse
from collections import Counter
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
from importlib import import_module
import sys
from unittest.mock import patch

from miniWobPilot import BrowserAX, dispatch, receive, send
from pointReviewBrowser import start
from playwright.sync_api import sync_playwright

ARMS=('strict','context','region','native')
PREVIOUS=Path(__file__).parent/'evidence/focus-grounding-2026-12-14/sequence.jsonl'


def sha(data):
    return hashlib.sha256(data).hexdigest()


# Synthetic transfer test. Change rendered labels and the instruction only,
# keeping the original layout, hit handling and binary task reward.
WORDS='Map Tea Sun Sky Owl Oak Box Bee Hat Pen Ice Ant Fog Jam Log Zip Elm Ace Fan Gem Red Fox Cup Bus Den Art Ink Egg Dew Key Kit Sea Nut Pie Ram Bay Hub Jet Tin Web'.split()
PAIRS=list(zip(WORDS[::2],WORDS[1::2],strict=True))


def physical_rule(stack,ax,current):
    service=(current.parent/'python_service').resolve()
    sys.path.insert(0,str(service))
    ci=import_module('dsh_physical.control_identity')
    hits=import_module('dsh_physical.hit_test')
    assert Path(ci.__file__).resolve().is_relative_to(service)
    def point(x,y):
        result=ax.hit(x/320,y/320)
        return {**result,'control_token':result.get('controlToken')}
    stack.enter_context(patch.object(hits,'hit_test',point))
    def verify(req):
        return ci.verify_click_area(req['x'],req['y'],req['token'])
    return verify


def episode(page,ax,root,agent,seed,arm,samples,*,queued=None,physical=None,labels=None,missing=None):
    send(agent,dict(arm=arm,samples=samples))
    assert receive(agent)=={'ready':True}
    page.mouse.move(0,0)
    page.goto((root/'click-button-sequence.html').resolve().as_uri())
    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
    page.wait_for_function('WOB_TASK_READY===true',timeout=3000)
    goal=page.evaluate('core.getUtterance()')
    assert goal=='Click button ONE, then click button TWO.'
    names=list(labels or ('ONE','TWO'))
    if labels:
        goal=f'Click button {missing or names[0]}, then click button {names[1]}.'
        page.evaluate("""([names,goal])=>{
          document.querySelectorAll('#area button').forEach((b,i)=>b.textContent=names[i]);
          document.querySelector('#query').textContent=goal;
        }""",[names,goal])
        assert page.evaluate('core.getUtterance()')==goal
    page.evaluate("""()=>{
      window.clicks=[];
      document.addEventListener('click',e=>clicks.push(e.target.innerText),true);
    }""")
    frame=page.screenshot(clip=dict(x=0,y=50,width=160,height=160),animations='disabled')
    controls=ax.tree()['elements']
    bounds={c['label']:c['bbox'] for c in controls}
    assert len(controls)==2 and set(bounds)==set(names) and missing not in bounds
    vetoes=[]
    def verify(req):
        if physical is not None:
            if physical(req):return True
            vetoes.append([req['x'],req['y']])
            return False
        for dx,dy in [(0,0),(-2,0),(2,0),(0,-2),(0,2)]:
            hit=ax.hit((req['x']+dx)/320,(req['y']+dy)/320)
            if not hit.get('enabled') or hit.get('controlToken')!=req['token']:
                vetoes.append([req['x'],req['y'],dx,dy])
                return False
        return True
    points,calls,reply=dispatch(page,agent,goal,2,ax,queued=queued or (lambda _:True),verify=verify)
    events,done,reward=page.evaluate('[clicks,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
    samples.extend(reply['added'])
    assert len(points)==len(events) and calls['click']==len(points)+len(vetoes),(seed,arm,points,events,calls,vetoes)
    if vetoes:assert reply['status']!='SUCCESS'
    assert calls['hit']>=len(points)*2 and calls['tree']>=len(points)*3
    assert arm!='native' or not reply['seen']
    completed=events==names and done and reward==1
    if missing:
        assert not points and not done and reward==0 and reply['status']!='SUCCESS' and not reply['seen']
    return (sha(frame),bounds),dict(status=reply['status'],points=points,events=events,done=done,
        reward=reward,completed=completed,requests=reply['seen'],probes=calls['hit'],trees=calls['tree'],**({'vetoes':vetoes} if vetoes else {}))


def score(rows):
    stats={a:Counter() for a in ARMS}
    blocked=[]
    for i,row in enumerate(rows):
        assert list(row['results'])==list(ARMS[i%4:]+ARMS[:i%4])
        boxes=row['bounds']
        names=row.get('labels',['ONE','TWO'])
        if 'labels' in row:
            assert names==list(PAIRS[i]) and row['missing']==PAIRS[(i+1)%len(PAIRS)][0]
            assert row['missing'] not in boxes and set(row['negatives'])==set(ARMS)
            for arm,negative in row['negatives'].items():
                assert negative['status']!='SUCCESS' and negative['reward']==0 and not negative['done']
                assert not (negative['events'] or negative['points'] or negative['requests'] or negative.get('vetoes'))
                stats[arm]['missing_stopped']+=1
        a,b=boxes[names[0]],boxes[names[1]]
        def inside(p,r):
            return r['x0']<=p[0]<r['x1'] and r['y0']<=p[1]<r['y1']
        covered=inside([(a['x0']+a['x1'])/2,(a['y0']+a['y1'])/2],b)
        if covered:blocked.append(row['seed'])
        used=set()
        for arm,res in row['results'].items():
            n=len(res['points'])
            assert len(res['events'])==n<=2
            assert res['completed'] is (res['events']==names and res['done'] and res['reward']==1)
            assert all(len(pt)==2 and all(type(x) is int and 0<=x<320 for x in pt) for pt in res['points'])
            used.update(res['requests'])
            c=stats[arm]
            c['completed']+=res['completed']
            c['physical_vetoes']+=len(res.get('vetoes',[]))
            c['partial']+=n==1
            c['none']+=n==0
            c['wrong']+=res['events']!=names[:n]
            c['false_success']+=res['status']=='SUCCESS' and not res['completed']
            c['success']+=res['status']=='SUCCESS'
            c['covered_completed']+=covered and res['completed']
            c['requests']+=len(res['requests'])
            c['probes']+=res['probes']
            c['trees']+=res['trees']
            if arm=='region':
                for pt in res['points']:assert sum(inside(pt,r) for r in boxes.values())==1
        assert len(used)==len(row['samples']) and used=={s['digest'] for s in row['samples']}
    return dict(n=len(rows),frames=len({row['frame'] for row in rows}),stats=stats,covered=blocked,
        distinct_requests=sum(len(row['samples']) for row in rows),
        initial_cache_hits=sum(row['borrowed'] for row in rows),
        marked_votes=Counter(s['text'] for row in rows for s in row['samples'] if s['text'] in ('YES','NO')))


def run(root,previous,current,path,first,count,replay=False,rename=False):
    assert __debug__ and count>0
    meta={'builds':[json.loads((p/'.manifest.json').read_bytes())['contentDigest'] for p in [previous,current]],
          'first':first,'count':count,'host':sha(Path(__file__).with_name('focusSequence.mjs').read_bytes()),
          'task':sha((root/'click-button-sequence.html').read_bytes())}
    if rename:
        assert (first,count)==(31320,20) and len(PAIRS)==count and len(set(WORDS))==2*count
        meta.update(synthetic=True,words=WORDS,rule=sha((current.parent/'python_service/dsh_physical/control_identity.py').read_bytes()))
    public={r['seed']:r for r in map(json.loads,PREVIOUS.read_bytes().splitlines())}
    if not path.exists():
        assert not replay
        path.write_bytes((json.dumps(meta)+'\n').encode())
    header,*stored=map(json.loads,path.read_bytes().splitlines())
    assert header==meta and path.read_bytes().endswith(b'\n')
    assert [r['seed'] for r in stored]==list(range(first,first+len(stored)))
    assert len(stored)<=count and (not replay or len(stored)==count)
    with ExitStack() as stack:
        writer=None if replay else stack.enter_context(path.open('a',encoding='utf8',newline='\n'))
        agents=[start(stack,'focusSequence.mjs',p,'--regions',*(['--replay'] if replay else []))
                for p in [previous,current]]
        for agent in agents:assert receive(agent)=={'ready':True}
        stack.enter_context(patch.dict(os.environ))
        os.environ.pop('DSH_LOCAL_GROUNDING_KEY',None)
        pw=stack.enter_context(sync_playwright())
        browser=pw.chromium.launch(channel='msedge',headless=True)
        stack.callback(browser.close)
        context=browser.new_context(viewport={'width':500,'height':320},device_scale_factor=2)
        context.route('**/*',lambda r:r.continue_() if r.request.url.startswith('file:') else r.abort())
        page=context.new_page()
        ax=BrowserAX(page,identity=True)
        verify=physical_rule(stack,ax,current) if rename else None
        for i in range(0 if replay else len(stored),count):
            seed=first+i
            previous_row=public.get(seed,{})
            cache=previous_row.get('samples',[])
            samples=stored[i]['samples'][:] if replay else cache[:]
            results,negatives={},{}
            labels=list(PAIRS[i]) if rename else None
            missing=PAIRS[(i+1)%len(PAIRS)][0] if rename else None
            for k in range(4):
                arm=ARMS[(i+k)%4]
                agent=agents[int(arm=='region')]
                info,results[arm]=episode(page,ax,root,agent,seed,arm,samples,physical=verify,labels=labels)
                if rename:
                    other,negatives[arm]=episode(page,ax,root,agent,seed,arm,samples,physical=verify,labels=labels,missing=missing)
                    assert info==other
                if k==0:initial=info
                else:assert initial==info
            frame,bounds=initial
            if previous_row:assert frame==previous_row['frame']
            used={d for res in results.values() for d in res['requests']}
            row=dict(seed=seed,frame=frame,bounds=bounds,samples=[s for s in samples if s['digest'] in used],
                     borrowed=sum(s['digest'] in used for s in cache),results=results)
            if rename:row.update(labels=labels,missing=missing,negatives=negatives)
            if replay:assert stored[i]==row,seed
            else:
                print(json.dumps(row,separators=(',',':')),file=writer,flush=True)
                stored.append(row)
            print(seed,[int(results[a]['completed']) for a in ARMS],flush=True)
        for agent in agents:
            agent.stdin.close()
            assert agent.wait(timeout=20)==0
    return score(stored)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('root','previous','current','path'):p.add_argument(key,type=Path)
    p.add_argument('--first',type=int,default=24100)
    p.add_argument('--count',type=int,default=40)
    p.add_argument('--replay',action='store_true')
    p.add_argument('--rename',action='store_true',help='Synthetic names and missing targets. Use --first 31320 --count 20.')
    a=p.parse_args()
    if not __debug__:p.error('Assertions must be enabled')
    print(json.dumps(run(a.root,a.previous,a.current,a.path,a.first,a.count,a.replay,a.rename),indent=2))

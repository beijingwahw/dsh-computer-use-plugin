"""Run four matched autonomous policies on fresh MiniWoB++ two-action episodes."""
import argparse
import hashlib
import json
import os
import re
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from miniWobPilot import BrowserAX, dispatch, receive, send
from pointReviewBrowser import start
from playwright.sync_api import sync_playwright

ARMS=('strict','context','focus','consensus')


def inspect_layout(ax,row,frame,name):
    # Replay-only audit. No geometry, target IDs or rewards go to the agent.
    rects={e['label']:e['bbox'] for e in ax.tree()['elements']}
    assert len(rects)==2 and name in rects
    box=rects[name]
    center=[(box['x0']+box['x1'])//2,(box['y0']+box['y1'])//2]
    first=row['samples'][0]
    assert all(res['requests'][0]==first['digest'] for res in row['results'].values())
    raw=json.loads(first['text'])
    proposal=None if raw==[-1,-1] else [min(319,v*320//1000) for v in raw]
    def owners(point):
        return [k for k,r in rects.items() if point and r['x0']<=point[0]<r['x1'] and r['y0']<=point[1]<r['y1']]
    return dict(seed=row['seed'],frame=hashlib.sha256(frame).hexdigest(),bounds=rects,proposal=proposal,
                center=center,proposal_boxes=owners(proposal),center_boxes=owners(center),
                top_center=ax.hit(center[0]/320,center[1]/320))


def run(root,dist,path,first,count,replay=False,layouts=None):
    stored=list(map(json.loads,path.read_bytes().splitlines())) if replay else []
    if replay:assert len(stored)==count
    if layouts is not None:
        expected=json.loads(layouts.read_bytes())
        assert replay and len(expected)==count
    build=json.loads((dist/'.manifest.json').read_bytes())['contentDigest']
    with ExitStack() as stack:
        writer=None if replay else stack.enter_context(path.open('x',encoding='utf8',newline='\n'))
        agent=start(stack,'focusSequence.mjs',dist,*(['--replay'] if replay else []))
        assert receive(agent)=={'ready':True}
        stack.enter_context(patch.dict(os.environ))
        os.environ.pop('DSH_LOCAL_GROUNDING_KEY',None)
        pw=stack.enter_context(sync_playwright())
        browser=pw.chromium.launch(channel='msedge',headless=True)
        stack.callback(browser.close)
        context=browser.new_context(viewport={'width':500,'height':320},device_scale_factor=2)
        context.route('**/*',lambda r:r.continue_() if r.request.url.startswith('file:') else r.abort())
        page=context.new_page()
        ax=BrowserAX(page)
        for i in range(count):
            seed=first+i
            samples=stored[i]['samples'] if replay else []
            results={}
            for k in range(len(ARMS)):
                arm=ARMS[(i+k)%len(ARMS)]
                send(agent,dict(arm=arm,samples=samples))
                assert receive(agent)=={'ready':True}
                page.mouse.move(0,0)
                page.goto((root/'click-button-sequence.html').resolve().as_uri())
                page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
                page.wait_for_function('WOB_TASK_READY===true',timeout=3000)
                goal=page.evaluate('core.getUtterance()')
                names=list(re.fullmatch(r'Click button (\w+), then click button (\w+)\.',goal).groups())
                page.evaluate("""()=>{
                  window.clicks=[];
                  document.addEventListener('click',e=>clicks.push(e.target.innerText),true);
                }""")
                frame=page.screenshot(clip=dict(x=0,y=50,width=160,height=160),animations='disabled')
                if k==0:
                    initial=(goal,frame)
                    if layouts is not None:
                        assert inspect_layout(ax,stored[i],frame,names[0])==expected[i],seed
                else:assert initial==(goal,frame)
                points,calls,reply=dispatch(page,agent,goal,2,ax)
                events,done,reward=page.evaluate('[clicks,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                samples.extend(reply['added'])
                assert len(points)==len(events) and calls['click']==len(points)
                assert calls['hit']>=len(points)*2 and calls['tree']>=len(points)*2
                completed=events==names and done and reward==1
                results[arm]=dict(status=reply['status'],steps=len(points),points=points,events=events,done=done,
                                  reward=reward,completed=completed,requests=reply['seen'])
            row=dict(seed=seed,digest=build,frame=hashlib.sha256(frame).hexdigest(),instruction=goal,
                     samples=samples,results=results)
            if replay:assert row==stored[i],seed
            else:print(json.dumps(row,separators=(',',':')),file=writer,flush=True)
            print(seed,[int(results[a]['completed']) for a in ARMS],flush=True)
        agent.stdin.close()
        assert agent.wait(timeout=12)==0
    return score(path,first,count)


def score(path,first,count):
    rows=list(map(json.loads,path.read_bytes().splitlines()))
    assert [r['seed'] for r in rows]==list(range(first,first+count))
    assert len({r['digest'] for r in rows})==1
    stats={arm:Counter() for arm in ARMS}
    for i,row in enumerate(rows):
        names=list(re.fullmatch(r'Click button (\w+), then click button (\w+)\.',row['instruction']).groups())
        assert list(row['results'])==list(ARMS[i%4:]+ARMS[:i%4])
        seen=set()
        for arm in ARMS:
            res=row['results'][arm]
            assert res['steps']==len(res['points'])==len(res['events'])<=2
            assert all(len(p)==2 and all(type(v) is int and 0<=v<320 for v in p) for p in res['points'])
            assert res['completed'] is (res['events']==names and res['done'] and res['reward']==1)
            seen.update(res['requests'])
            c=stats[arm]
            c['n']+=1
            c['completed']+=res['completed']
            c['partial']+=res['steps']==1
            c['misdirected']+=res['events']!=names[:res['steps']]
            c['claimed']+=res['status']=='SUCCESS'
            c['false_success']+=res['status']=='SUCCESS' and not res['completed']
            c['negative_reward']+=res['reward']<0
            c['requests']+=len(res['requests'])
        assert len(seen)==len(row['samples']) and seen=={s['digest'] for s in row['samples']}
    return dict(stats=stats,distinct_instructions=len(set(r['instruction'] for r in rows)),
                distinct_frames=len(set(r['frame'] for r in rows)),unique_requests=sum(len(r['samples']) for r in rows))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('dist',type=Path)
    p.add_argument('path',type=Path)
    p.add_argument('--start',type=int,default=12600)
    p.add_argument('--count',type=int,default=20)
    p.add_argument('--replay',action='store_true')
    p.add_argument('--layouts',type=Path,help='Also verify the saved AX rectangles and topmost center hit during replay')
    options=p.parse_args()
    if not __debug__ or options.count<1:p.error('Assertions and positive count required')
    if options.layouts and not options.replay:p.error('Layout checks are replay-only')
    print(json.dumps(run(options.root,options.dist,options.path,options.start,options.count,options.replay,options.layouts),indent=2))

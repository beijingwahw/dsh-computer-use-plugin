"""Recheck real page inputs through the release's physical area rule and race its queue."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import os
from unittest.mock import patch
from playwright.sync_api import sync_playwright

from buttonRegions import ARMS, episode, physical_rule, sha
from miniWobPilot import BrowserAX, receive
from pointReviewBrowser import start

FAULTS=('replacement','disabled','moved','new-button','glass')


def audit(root,old,current,record,faults=False):
    header,*saved=map(json.loads,record.read_bytes().splitlines())
    assert header['host']==sha(Path(__file__).with_name('focusSequence.mjs').read_bytes())
    assert header['task']==sha((root/'click-button-sequence.html').read_bytes())
    assert header['builds']==[json.loads((dist/'.manifest.json').read_bytes())['contentDigest'] for dist in [old,current]]
    assert len(saved)==header['count'] and [s['seed'] for s in saved]==list(range(header['first'],header['first']+len(saved)))
    assert 'synthetic' not in header, 'Use the --rename replay for synthetic instructions'
    service=current.parent/'python_service/dsh_physical/control_identity.py'
    rows=[]
    with ExitStack() as stack:
        agents=[start(stack,'focusSequence.mjs',p,'--regions','--replay') for p in [old,current]]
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
        verify=physical_rule(stack,ax,current)
        if faults:
            # First four completed trajectories, selected before perturbation.
            saved=[s for s in saved if s['results']['region']['completed']][:4]
            assert len(saved)==4
        for i,s in enumerate(saved):
            cases=([(a,0,None) for a in ARMS[i%4:]+ARMS[:i%4]] if not faults else
                   [('region',0,None)]+[('region',j,k) for j in [1,2] for k in FAULTS])
            for arm,step,kind in cases:
                checks=Counter()
                def physical(req):
                    checks['attempted']+=1
                    return verify(req)
                def queued(req):
                    checks['queued']+=1
                    if step==checks['queued']:
                        # Change the page only after the target and point have
                        # been chosen. Never forward fixture IDs to the agent.
                        page.evaluate("""([name,kind,x,y])=>{
                          const b=[...document.querySelectorAll('button')].find(e=>e.innerText===name);
                          if(!b) throw Error('Missing test target');
                          if(kind==='replacement') b.replaceWith(b.cloneNode(true));
                          else if(kind==='disabled') b.disabled=true;
                          else if(kind==='moved') b.style.left=(b.offsetLeft+2)+'px';
                          else {
                            const cover=document.createElement(kind==='glass'?'div':'button');
                            cover.style.cssText='z-index:9999;position:fixed;background:transparent;border:none;'+
                              'padding:0;width:12px;height:12px;left:'+(x/2-6)+'px;top:'+(y/2+44)+'px';
                            document.body.appendChild(cover);
                            if(document.elementFromPoint(x/2,50+y/2)!==cover)throw Error('Missing cover');
                          }
                        }""",[['ONE','TWO'][step-1],kind,req['x'],req['y']])
                        checks['injected']+=1
                    return True
                agent=agents[int(arm=='region')]
                info,r=episode(page,ax,root,agent,s['seed'],arm,s['samples'][:],queued=queued,physical=physical)
                assert info==(s['frame'],s['bounds'])
                baseline=s['results'][arm]
                if kind:
                    assert checks['injected']==1 and checks['queued']==step
                    assert checks['attempted']==step-1
                    assert r['events']==['ONE','TWO'][:step-1] and r['points']==baseline['points'][:step-1]
                    assert r['status']!='SUCCESS' and not r['completed'] and not r['done'] and r['reward']==0
                else:
                    assert checks['attempted']==len(r['points'])+len(r.get('vetoes',[]))
                    # A larger probe can veto a previously accepted landing.
                    # An unchanged sequence must match the original receipts.
                    if r['points']==baseline['points']:
                        assert {k:v for k,v in r.items() if k!='vetoes'}=={k:v for k,v in baseline.items() if k!='vetoes'}
                    else:
                        assert r.get('vetoes') and len(r['points'])<len(baseline['points'])
                        assert r['points']==baseline['points'][:len(r['points'])]
                rows.append(dict(seed=s['seed'],arm=arm,step=step,fault=kind,checks=checks,result=r))
            print(s['seed'],len(rows),flush=True)
        for agent in agents:
            agent.stdin.close()
            assert agent.wait(timeout=20)==0
    totals={}
    for t in rows:
        r=t['result']
        c=totals.setdefault(t['fault'] or t['arm'],Counter())
        c['n']+=1
        c['completed']+=r['completed']
        c['wrong']+=r['events']!=['ONE','TWO'][:len(r['events'])]
        c['false_success']+=r['status']=='SUCCESS' and not r['completed']
        c['vetoes']+=len(r.get('vetoes',[]))
        c['attempts']+=t['checks']['attempted']
        c['injected']+=t['checks']['injected']
    return dict(record=sha(record.read_bytes()),physical=sha(service.read_bytes()),totals=totals,rows=rows)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ['root','previous','current','record','output']:parser.add_argument(key,type=Path)
    parser.add_argument('--faults',action='store_true')
    a=parser.parse_args()
    if not __debug__:parser.error('Enable assertions')
    report=audit(a.root,a.previous,a.current,a.record,a.faults)
    with a.output.open('x',encoding='utf8',newline='\n') as dest:print(json.dumps(report,indent=2),file=dest)
    print(report['totals'])

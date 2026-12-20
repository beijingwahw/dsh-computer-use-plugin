"""Alternate the two supported paths on the same isolated browser tab.
Both arms receive the same visible instruction and sensitive fixture approval.
"""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
from statistics import median

from browserChoices import TASKS, check, episode, host, read, receive, write
from miniWobPilot import BrowserAX
from nativeGoalPilot import episode as native
from pointReviewBrowser import start


def compare(rows):
    assert len(rows)==32
    groups={}
    for i,row in enumerate(rows):
        assert row['first']==('browser' if i%2 else 'native')
        n,r=row['native'],row['browser']
        assert n['task']==r['task']==TASKS[i//8] and n['seed']==r['seed']==10500+i%8
        assert n['instruction']==r['instruction'] and n['frame_sha256']==r['frame_sha256']
        assert n['success']==bool(n['done'] and n['raw_reward']==1)
        assert r['digest']==rows[0]['browser']['digest'] and r['mode']=='alternating'
        check(r)
        for k in ('all',r['task'],row['first']+'_first'):
            groups.setdefault(k,[]).append(row)
    def stats(batch):
        both=[q for q in batch if q['native']['success'] and q['browser']['success']]
        result=dict(n=len(batch),both_completed=len(both))
        for arm in ('native','browser'):
            result[arm]={'completed':sum(q[arm]['success'] for q in batch),
                         'p50_ms':median(q[arm]['elapsed_ms'] for q in both) if both else None}
        diffs=[q['native']['elapsed_ms']-q['browser']['elapsed_ms'] for q in both]
        result['paired_median_saved_ms']=median(diffs) if diffs else None
        result['faster']=sum(d>0 for d in diffs)
        result['same_click_count']=sum(len(q['native']['points'])==len(q['browser']['events']) for q in both)
        return result
    return {k:stats(b) for k,b in groups.items()}


def run(args):
    os.environ.pop('DSH_LOCAL_GROUNDING_KEY',None)
    build=json.loads((args.dist/'.manifest.json').read_bytes())['contentDigest']
    args.mode='alternating'
    records=[]
    with ExitStack() as stack:
        web,page=host(stack,args.dist)
        ax=BrowserAX(page,with_state=True)
        desk=start(stack,'miniWobPilot.mjs',args.dist,'--native','--raw-goal','--fixture-submit')
        assert receive(desk)=={'ready':True}
        for task in TASKS:
            for seed in range(10500,10508):
                order=('native','browser') if seed%2==0 else ('browser','native')
                row={'first':order[0]}
                for arm in order:
                    page.mouse.move(0,0)
                    if arm=='native':
                        row[arm]=native(page,desk,ax,args.root,task,seed)
                    else:
                        row[arm]=episode(args,page,web,task,seed,build)
                write(args.output,row)
                print(task,seed,[(a,row[a]['success'],row[a]['elapsed_ms']) for a in order],flush=True)
                records.append(row)
        for agent in (desk,web):
            agent.stdin.close()
            assert agent.wait(timeout=15)==0
    print(compare(records))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('dist',type=Path,nargs='?')
    parser.add_argument('--audit',action='store_true')
    parser.add_argument('--output',required=True,type=argparse.FileType('x',encoding='utf8'))
    args=parser.parse_args()
    if not __debug__:
        parser.error('assertions must be enabled')
    if args.audit:
        write(args.output,compare(read(args.root)))
    else:
        run(args)

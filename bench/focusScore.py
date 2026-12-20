"""Score matched OSWorld-G trajectories, including every refusal task.

The consensus result is replayed against both stored requests in the release.
No service, screenshot access by the model, or free-form judgments are needed.
"""
import argparse
from bisect import bisect_right
from math import ceil,dist,exp,floor,hypot,sqrt
import base64
from collections import Counter,defaultdict
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess

from contextGrounding import digest,COMMIT,IMAGES,LABELS,validate
from contextGroundingScore import hit,classifications
from focusGrounding import corpus,manifest

ARMS=('single','strict','context','focus','consensus')


def prediction(record,key):
    entry=record[key]
    return entry['output']


def focus_checks(size,first,sample,decision):
    """Reconstruct both distances independently, including any initial resize.

    Track what each check rejected, without changing any returned coordinate.
    """
    answer=json.loads(sample['text'])
    assert type(answer) is list and len(answer)==2 and all(type(v) is int for v in answer)
    if answer==[-1,-1]:
        assert decision=='refused'
        return 'refused'
    assert all(0<=v<=1000 for v in answer)
    ratio=min(1,sqrt(4194304/(size[0]*size[1])))
    original,warped=[],[]
    for length,peak,val in zip(size,first,answer,strict=True):
        n=floor(length*ratio)
        resize=n/length
        center=(peak+.5)*resize
        obs=min(n-1,val*n//1000)+.5
        integral=[0.]
        for i in range(n):
            integral.append(integral[-1]+1+2.5*exp(-.5*((i+.5-center)/(.105*n))**2))
        scale=n/integral[-1]
        k=floor(center)
        projected=(integral[k]+(center-k)*(integral[k+1]-integral[k]))*scale
        warped.append((projected-obs)/resize)
        t=obs/scale
        lo=bisect_right(integral,t)-1
        mapped=lo+(t-integral[lo])/(integral[lo+1]-integral[lo])
        original.append((mapped-center)/resize)
    tol=min(24,max(4,min(size)*.015))
    passed=(hypot(*original)<=tol,hypot(*warped)<=tol)
    assert decision==(first if all(passed) else 'disagreement')
    return {(True,True):'both_pass',(True,False):'original_only',
            (False,True):'warped_only',(False,False):'both_fail'}[passed]


def verify_coordinates(row,size):
    # Independent reconstruction from the raw normalized answers.
    w,h=size
    def coord(sample,width,height):
        x,y=json.loads(sample['text'])
        if (x,y)==(-1,-1):return 'refused'
        return [min(n-1,v*n//1000) for n,v in [(width,x),(height,y)]]
    first=coord(row['base'][0],w,h)
    assert prediction(row,'single')==first
    if first=='refused':return
    cw,ch=ceil(w*.55),ceil(h*.55)
    dx=max(0,min(w-cw,floor(first[0]-.38*cw+.5)))
    dy=max(0,min(h-ch,floor(first[1]-.62*ch+.5)))
    tol=min(24,max(4,min(size)*.015))
    crop=coord(row['base'][1],cw,ch)
    if crop=='refused':
        assert prediction(row,'strict')=='refused'
        return
    close=dist(first,[dx+crop[0],dy+crop[1]])<=tol
    assert prediction(row,'strict')==(first if close else 'disagreement')
    if close:return
    pad=ceil(w/8)
    offset=coord(row['base'][2],w+pad,h+ceil(h/8))
    if offset!='refused':
        x,y=offset[0]-pad,offset[1]
        offset=first if x>=0 and y<h and dist(first,(x,y))<=tol else 'disagreement'
    assert prediction(row,'context')==offset
    return focus_checks(size,first,row['extra'][0],prediction(row,'focus'))


def verify_pair(task,i,row,base):
    assert row['row']==base['row']==i
    assert set(row)==set(base)|{'extra','focus'} and all(row[key]==val for key,val in base.items())
    assert row['instruction']==hashlib.sha256(task['instruction'].encode()).hexdigest()
    times=[s['ms'] for s in base['base']]
    validate(dict(row=i,single=prediction(row,'single'),strict=prediction(row,'strict'),
                  context=prediction(row,'context'),evidence=row['context']['evidence'],calls=len(times),
                  response_ms=times,elapsed=times[-1]),i,task['image_size'])
    for sample in base['base']+row['extra']:
        assert set(sample)=={'text','digest','ms'} and re.fullmatch('[0-9a-f]{64}',sample['digest'])
        assert type(sample['ms']) is int and sample['ms']>=0
        coords=json.loads(sample['text'])
        assert len(coords)==2 and all(type(v) is int for v in coords)
        assert coords==[-1,-1] or all(0<=v<=1000 for v in coords)
    first=prediction(row,'single')
    strict=prediction(row,'strict')
    focus=prediction(row,'focus')
    assert len(row['extra'])==int(strict=='disagreement')
    if strict!='disagreement':assert row['focus']==row['strict']
    else:assert focus==first or focus in ('disagreement','refused')
    for arm in ARMS[:-1]:
        output=prediction(row,arm)
        count={'single':1,'strict':min(len(times),2)}.get(arm,len(times))
        evidence=None if not isinstance(output,list) else (
          'single-view' if arm=='single' else 'two-views' if isinstance(strict,list) else arm+'-agreement')
        assert row[arm]==dict(output=output,calls=count,evidence=evidence)
    return verify_coordinates(row,task['image_size'])


def paired_interval(by_image):
    # Shared screenshots correlate errors. Resample whole image clusters.
    rng=random.Random(261205094)
    data=list(by_image.values())
    samples=[]
    for _ in range(5000):
        sample=rng.choices(data,k=len(data))
        samples.append(round(100*sum(v[0] for v in sample)/sum(v[1] for v in sample),3))
    samples.sort()
    return [samples[125],samples[4874]]


def evaluate(root,dist,prior,file):
    base_header,*originals=map(json.loads,prior.read_bytes().splitlines())
    header,*pairs=map(json.loads,file.read_bytes().splitlines())
    assert base_header['phase']=='base' and header['phase']=='compare' and header['previous']==digest(prior)
    for meta in (header,base_header):
        assert meta['labels']==LABELS['OSWorld-G.json'] and meta['images']==IMAGES and meta['commit']==COMMIT
    assert header['program']==manifest(dist)
    tasks=corpus(root)
    assert len(tasks)==len(originals)==len(pairs)==564
    labels=classifications(root,tasks)
    groups=defaultdict(lambda:defaultdict(Counter))
    per_image=defaultdict(lambda:defaultdict(lambda:[0,0]))
    comparisons=defaultdict(Counter)
    checks=defaultdict(Counter)
    service_calls=0
    frame_hashes={}
    host=Path(__file__).with_name('focusEvidence.mjs')
    with subprocess.Popen(['node',str(host),str(dist)],stdin=subprocess.PIPE,stdout=subprocess.PIPE) as agent:
        try:
            for i,(task,base,row) in enumerate(zip(tasks,originals,pairs,strict=True)):
                check=verify_pair(task,i,row,base)
                name=task['image_path']
                path=root/'images'/name
                if name not in frame_hashes:frame_hashes[name]=digest(path)
                assert frame_hashes[name]==row['frame']
                service_calls+=len(row['base'])+len(row['extra'])
                requires_focus=row['context']['evidence']=='context-agreement'
                if requires_focus:
                    request={'image':base64.b64encode(path.read_bytes()).decode('ascii'),
                             'instruction':task['instruction'],'saved':row}
                    agent.stdin.write((json.dumps(request)+'\n').encode())
                    agent.stdin.flush()
                    row['consensus']=json.loads(agent.stdout.readline())
                    assert row['consensus']['calls']==4 and prediction(row,'consensus')==prediction(row,'focus')
                else:
                    # Identical prefix, no fourth inference authorised.
                    row['consensus']=row['context']
                absent=task['box_type']=='refusal'
                correct={}
                states={}
                for arm in ARMS:
                    point=prediction(row,arm)
                    given=isinstance(point,list)
                    if absent:
                        outcome='absent_point' if given else 'absent_withheld'
                    elif not given:outcome='visible_withheld'
                    else:outcome='hit' if hit(point,task) else 'miss'
                    states[arm]=outcome
                    correct[arm]=int(outcome in ('hit','absent_withheld'))
                    for group in dict.fromkeys(['all',task['box_type'],*labels[task['id']]]):
                        counts=groups[group][arm]
                        counts['n']+=1
                        counts[outcome]+=1
                        counts['combined_correct']+=correct[arm]
                        counts['inferences']+=row[arm]['calls']
                        if not given:counts[point]+=1
                if check:checks[check][states['single']]+=1
                for a,b in [('focus','strict'),('focus','context'),('consensus','strict'),('consensus','context')]:
                    tag=a+'_vs_'+b
                    change=correct[a]-correct[b]
                    comparisons[tag][{1:'wins',0:'ties',-1:'losses'}[change]]+=1
                    if states[a]!=states[b]:comparisons[tag][states[b]+'_to_'+states[a]]+=1
                    cluster=per_image[tag][name]
                    cluster[0]+=change
                    cluster[1]+=1
            agent.stdin.close()
            assert agent.wait(timeout=20)==0
        finally:
            if agent.poll() is None:agent.kill()
    assert len(frame_hashes)==251 and groups['refusal']['single']['n']==54
    assert sum(sum(g.values()) for g in checks.values())==groups['all']['strict']['disagreement']
    for tag,counts in comparisons.items():
        counts['paired_delta_pp']=round((counts['wins']-counts['losses'])*100/len(tasks),3)
        counts['image_cluster_bootstrap_95_pct_pp']=paired_interval(per_image[tag])
    return {'base_sha256':digest(prior),'pairs_sha256':digest(file),'consensus_host':digest(host),
            'dataset_commit':COMMIT,'screens':len(frame_hashes),'model_calls':service_calls,
            'scores':groups,'paired':comparisons,'focus_checks_by_initial_outcome':checks}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('dist',type=Path)
    p.add_argument('prior',type=Path)
    p.add_argument('file',type=Path)
    args=p.parse_args()
    if not __debug__:p.error('Assertions required')
    print(json.dumps(evaluate(args.root,args.dist,args.prior,args.file),indent=2,sort_keys=True))

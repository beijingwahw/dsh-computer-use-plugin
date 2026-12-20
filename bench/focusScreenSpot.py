"""Measure one new view conditional on previously recorded ScreenSpot-v2 disagreements."""
import argparse
import base64
from collections import Counter,defaultdict
import hashlib
import json
from pathlib import Path
import subprocess

from contextGrounding import digest,validate
from contextReplay import cohort,IMAGES,FROZEN
from focusGrounding import manifest
from focusScore import focus_checks
from screenspotV2 import outcome,verify

REFERENCE=Path(__file__).parent/'evidence/context-view-2026-12-13/recovery.jsonl'
FINGERPRINT='9aac368bbdabb21996faf26a2e17b1cef884223efc7634a758eaffc9534d1171'


def frozen(data):
    selected=cohort(data)
    header,*rows=map(json.loads,verify(REFERENCE,FINGERPRINT).read_bytes().splitlines())
    assert header['frozen']==FROZEN and header['images']==IMAGES
    for (i,_,_,_,size),row in zip(selected,rows,strict=True):
        validate(row,i,size)
        assert row['strict']=='disagreement' and isinstance(row['single'],list)
    return selected,rows


def frames(data,selected):
    import duckdb
    names={r['img_filename'] for _,_,r,_,_ in selected}
    found={}
    for i,expected in enumerate(IMAGES):
        path=verify(data/f'test-{i:05d}-of-00002.parquet',expected)
        images=duckdb.read_parquet(str(path)).project('file_name, image.bytes').execute()
        while entry:=images.fetchone():
            name,pixels=entry
            if name in names: assert found.setdefault(name,pixels)==pixels
    assert found.keys()==names
    return found


def score(data,dest):
    selected,originals=frozen(data)
    header,*rows=map(json.loads,dest.read_bytes().splitlines())
    assert header['reference']==FINGERPRINT and header['images']==IMAGES
    groups={}
    checks=defaultdict(Counter)
    for (i,platform,task,_,size),base,current in zip(selected,originals,rows,strict=True):
        assert current['row']==i and current['proposal']==base['single']
        value=current['output']
        assert value==base['single'] or value in ('refused','disagreement','frame')
        assert current['calls']==int(value!='frame')
        assert (value=='frame')==('sample' not in current)
        check='frame' if value=='frame' else focus_checks(size,base['single'],current['sample'],value)
        checks[check][outcome(base['single'],task['bbox'])]+=1
        for name in ['all',platform,task['data_type']]:
            group=groups.setdefault(name,Counter())
            group['n']+=1
            group['calls']+=current['calls']
            group['frame_rejected']+=value=='frame'
            for method,point in [('offset',base['context']),('focus',value),
                                 ('both',value if isinstance(base['context'],list) else None)]:
                result=outcome(point if isinstance(point,list) else None,task['bbox'])
                group[method+'_'+result]+=1
    return {'conditional_only':True,'sha256':digest(dest),'reference':FINGERPRINT,'groups':groups,
            'focus_checks_by_initial_outcome':checks}


def run(data,dist,dest,replay=False):
    selected,originals=frozen(data)
    pixels=frames(data,selected)
    host=Path(__file__).with_name('focusEvidence.mjs')
    meta={'program':manifest(dist),'reference':FINGERPRINT,'images':IMAGES,'probe':digest(host)}
    if not dest.exists():
        assert not replay
        dest.write_bytes((json.dumps(meta)+'\n').encode())
    header,*saved=map(json.loads,dest.read_bytes().splitlines())
    assert meta==header and len(saved)<=len(selected)
    assert dest.read_bytes().endswith(b'\n')
    if replay:assert len(saved)==len(selected)
    cmd=['node',str(host),str(dist)]
    with dest.open('r' if replay else 'a',encoding='utf8',newline='\n') as f, subprocess.Popen(
            cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as agent:
        try:
            for j,((i,_,task,_,size),row) in enumerate(zip(selected,originals,strict=True)):
                buf=pixels[task['img_filename']]
                if not replay and j<len(saved):
                    assert saved[j]['row']==i and saved[j]['frame']==hashlib.sha256(buf).hexdigest()
                    continue
                request={'image':base64.b64encode(buf).decode('ascii'),'instruction':task['instruction'],
                         'proposal':row['single'],'size':size}
                if replay:request['replay']=saved[j]
                agent.stdin.write((json.dumps(request)+'\n').encode())
                agent.stdin.flush()
                result=dict(row=i,proposal=row['single'],**json.loads(agent.stdout.readline()))
                assert result['frame']==hashlib.sha256(buf).hexdigest()
                if replay:assert saved[j]==result
                else:print(json.dumps(result,separators=(',',':')),file=f,flush=True)
                if j%40==0:print(j+1,'of',len(selected),flush=True)
            agent.stdin.close()
            assert agent.wait(timeout=15)==0
        finally:
            if agent.poll() is None:agent.kill()


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('data',type=Path)
    p.add_argument('dist',type=Path)
    p.add_argument('dest',type=Path)
    p.add_argument('--replay',action='store_true')
    p.add_argument('--score-only',action='store_true')
    args=p.parse_args()
    if not __debug__:p.error('Assertions required')
    if not args.score_only:run(args.data,args.dist,args.dest,args.replay)
    print(json.dumps(score(args.data,args.dest),indent=2))

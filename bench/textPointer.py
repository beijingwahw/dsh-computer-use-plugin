"""Fetch only public test frames and metadata. Keep images outside the checkout."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from hashlib import sha256
from urllib.request import urlopen
from collections import Counter,defaultdict
from textStyleAudit import sample_score
import random
import argparse
import json
import time

REV='5a421276ad8bfe813116df04482f81a6201fef13'
ROOT='https://huggingface.co/datasets/WarmwindOS/pointerbench/resolve/'+REV+'/pointerbench-text/data/test/'
META='f3a1503075389d4928409e5cd4936aeef7ddff298f4ffd1dee880dc40699eeab'


def fetch(folder):
    folder.mkdir(parents=True,exist_ok=True)
    def get(name):
        target=folder/name
        def validate(data):
            if name=='metadata.jsonl':
                assert sha256(data).hexdigest()==META
            else:
                assert data[:8]==b'\x89PNG\r\n\x1a\n' and data[16:24]==b'\0\0\4\0\0\0\3\0'
                assert data.endswith(b'IEND\xaeB\x60\x82')
        for attempt in range(5):
            try:
                if target.exists():
                    validate(target.read_bytes())
                    return
                with urlopen(ROOT+name,timeout=55)as resp:
                    assert resp.status==200
                    data=resp.read(4*1024*1024)
                validate(data)
                with target.open('xb')as f:
                    f.write(data)
                return
            except (OSError,AssertionError):
                if attempt==4:raise
                time.sleep(2**attempt)
    get('metadata.jsonl')
    with ThreadPoolExecutor(max_workers=5)as pool:
        for n,_ in enumerate(pool.map(get,[f'{i:04d}.png'for i in range(500)]),1):
            if n%25==0:print('frames',n,flush=True)


def pointer_inputs(folder,limit):
    rows=(folder/'metadata.jsonl').read_bytes()
    assert sha256(rows).hexdigest()==META
    for i,l in enumerate(rows.splitlines()[:limit]):
        t=json.loads(l)
        assert t['file_name']==f'{i:04d}.png' and t['id']==f'pbt_{i:04d}'
        yield dict(id=t['id'],goal=t['instruction'],image=sha256((folder/t['file_name']).read_bytes()).hexdigest())


def hit(out,t):
    if out is None:return False
    assert set(out) in [{'point'},{'box'}]
    a,b,c,e=t['bbox']
    if 'point' in out:
        point=out['point']
        assert set(point)=={'x','y'} and all(type(v) in [float,int] and 0<=v<1 for v in point.values())
        return t['answer_type']=='point' and a<=point['x']*1024<=c and b<=point['y']*768<=e
    box=out['box']
    assert set(box)=={'x0','x1','y0','y1'} and all(type(v) in [float,int] and 0<=v<=1 for v in box.values())
    x,y,X,Y=[box[k]*n for k,n in [('x0',1024),('y0',768),('x1',1024),('y1',768)]]
    assert x<X and y<Y
    area=max(0,min(X,c)-max(x,a))*max(0,min(Y,e)-max(y,b))
    rule=t['eval']
    return t['answer_type']=='bbox' and area/((c-a)*(e-b))>=rule['min_coverage'] and area/((X-x)*(Y-y))>=rule['min_precision']


def series(records,name):
    rows=[json.loads(l) for l in (records/name).read_bytes().splitlines()]
    table={r['id']:r for r in rows}
    assert len(rows)==len(table)==500
    return table


def score(folder,cache,records,tool):
    control=series(records,'pointer-3.jsonl')
    primary=series(records,'pointer-11.jsonl')
    replay=series(records,'tool.jsonl') if tool else None
    labels=[json.loads(l)for l in (folder/'metadata.jsonl').read_bytes().splitlines()]
    groups=defaultdict(Counter)
    inputs=list(pointer_inputs(folder,500))
    assert len(inputs)==len(labels)==len({r['image']for r in inputs})==500
    assert sha256(b''.join(json.dumps(r).encode()+b'\n'for r in inputs)).hexdigest()==json.loads((records/'design.json').read_bytes())['pointer']['inputs']
    delta=[]
    for i,(source,t) in enumerate(zip(inputs,labels)):
        uid=source['id']
        assert t['image_size']==[1024,768] and t['bbox']==t['eval']['bbox']
        assert t['answer_type'] in ['point','bbox']
        old,new=control[uid],primary[uid]
        for mode,r in [('3',old),('11',new)]:
            assert set(r)=={'id','image','ocr','parsed','out'} and r['image']==source['image']
            raw=(cache/mode/f'{i:04d}.json').read_bytes()
            assert sha256(raw).hexdigest()==r['ocr']
            cached=json.loads(raw)
            assert cached['mode']==mode and cached['image']==source['image']
            assert cached['scale']==(1 if mode=='3'else 2)
            assert type(r['parsed']) is bool and (r['parsed'] or r['out'] is None)
        assert old['parsed']==new['parsed']
        if replay is not None:
            r=replay[uid]
            assert r==dict(id=uid,image=source['image'],captures=int(new['parsed']),out=new['out']),uid
        a,b=hit(old['out'],t),hit(new['out'],t)
        row=Counter(n=1,correct=int(b),wrong=int(not b and new['out'] is not None),abstain=int(new['out'] is None),
                    control=int(a),control_wrong=int(not a and old['out'] is not None),control_abstain=int(old['out'] is None),
                    gain=int(b and not a),loss=int(a and not b),parsed=int(new['parsed']))
        groups['all'].update(row)
        if i<100:
            groups['development'].update(row)
        else:
            delta.append(int(b)-int(a))
            groups['evaluation'].update(row)
            for k in ['data_type','category','answer_type','difficulty','language']:
                groups[k+'/'+t[k]].update(row)
    rng=random.Random(15122026)
    ci=sorted(sum(rng.choices(delta,k=len(delta)))*100/len(delta)for _ in range(10000))
    return dict(scores=groups,bootstrap_95_pp=[ci[250],ci[9749]],tool_replay=tool)


def documents(records,source,cache):
    design=json.loads((records/'design.json').read_bytes())
    assert sha256((records/'sample.json').read_bytes()).hexdigest()==design['drag']['manifest']
    previous=records.parent/'text-style-2026-12-15'
    all_rows=[]
    for root in [previous/'first-sample',previous,previous/'third',records]:
        all_rows+=json.loads((root/'sample.json').read_bytes())
    assert len(all_rows)==len({r['id']for r in all_rows})==len({r['jpg'][2] for r in all_rows})==1024
    assert all(b['jpg'][0]>a['jpg'][0]for a,b in zip(all_rows,all_rows[1:]))
    report=sample_score(records,source)
    for l in (records/'sample-predictions.jsonl').read_bytes().splitlines():
        r=json.loads(l)
        block=json.loads((cache/(r['id']+'.jpg.json')).read_bytes())
        assert block['sha256']==sha256((source/'images'/(r['id']+'.jpg')).read_bytes()).hexdigest()
        assert sha256(json.dumps(block['blocks'],separators=(',',':'),ensure_ascii=False).encode()).hexdigest()==r['ocr']
    return report


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Keep assertions enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('--fetch',action='store_true')
    parser.add_argument('--inputs',type=Path)
    parser.add_argument('--records',type=Path)
    parser.add_argument('--cache',type=Path)
    parser.add_argument('--tool',action='store_true')
    parser.add_argument('--drag',type=Path)
    parser.add_argument('--blocks',type=Path)
    parser.add_argument('--out',type=Path)
    args=parser.parse_args()
    if args.fetch:fetch(args.folder)
    if args.inputs:
        with args.inputs.open('x',encoding='utf8',newline='\n') as f:
            for r in pointer_inputs(args.folder,500):print(json.dumps(r),file=f)
    if args.out:
        result=score(args.folder,args.cache,args.records,args.tool)
        if args.drag:
            result['drag']=documents(args.records,args.drag,args.blocks)
            print('DragOn',result['drag']['scores']['all'])
        print('PointerBench',result['scores']['evaluation'])
        with args.out.open('x',encoding='utf8',newline='\n') as f:
            print(json.dumps(result,indent=2,sort_keys=True),file=f)

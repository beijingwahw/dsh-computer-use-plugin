"""Local field grounding evaluation on pinned CORD-v2 and PointerBench-Text images."""
import json
from pathlib import Path
from hashlib import sha256
from urllib.request import Request,urlopen
from concurrent.futures import ThreadPoolExecutor
import time
REV='7f0115a4b758a71d6473b8d085751692da2fef98'
FILES={'test':('9c204eb3f4e11791',234202795,'51c65f1788faff392abe2a0b55b023eb23e9be551c509138eaa3a832514224e7'),
       'validation':('cc3c5779fe22e8ca',242080800,'0d0f6dac11fdcc549de2746aa9f53136a3bc22a2a1aff2b0b847f7622ad60c15')}

def fetch(folder,part):
    folder.mkdir(exist_ok=True,parents=True)
    suffix,size,checksum=FILES[part]
    dest=folder/(part+'.parquet')
    url=f'https://huggingface.co/datasets/naver-clova-ix/cord-v2/resolve/{REV}/data/{part}-00000-of-00001-{suffix}.parquet'
    step=8*1024**2
    def read(start):
        n=min(size-start,step)
        for i in range(5):
            try:
                req=Request(url,headers={'Range':f'bytes={start}-{start+n-1}'})
                with urlopen(req,timeout=90) as r:
                    assert r.status==206 and r.headers['Content-Range']==f'bytes {start}-{start+n-1}/{size}'
                    b=r.read(n+1)
                    assert len(b)==n
                    return b
            except (AssertionError,OSError):
                if i==4:raise
                time.sleep(2**i)
    if not dest.exists():
        with ThreadPoolExecutor(max_workers=4)as pool:
            raw=b''.join(pool.map(read,range(0,size,step)))
        assert sha256(raw).hexdigest()==checksum
        with dest.open('xb')as f:f.write(raw)
    assert sha256(dest.read_bytes()).hexdigest()==checksum
    return dest
def prepare(folder,part):
    import duckdb,io
    from PIL import Image
    source=fetch(folder,part)
    dest=folder/part
    dest.mkdir(exist_ok=True)
    frames=[]
    for i,(image,gt) in enumerate(duckdb.sql('select image,ground_truth from read_parquet(?)',params=[str(source)]).fetchall()):
        t=json.loads(gt)
        size=t['meta']['image_size']
        with Image.open(io.BytesIO(image['bytes']))as raw:
            assert raw.size==(size['width'],size['height'])
            assert raw.format=='PNG'
            pic=raw.convert('RGB')
        pic.thumbnail((1200,1200),Image.Resampling.LANCZOS)
        name=f'{i:04d}.png'
        pic.save(dest/name)
        frames.append(dict(id=i,image=sha256((dest/name).read_bytes()).hexdigest(),size=pic.size))
        (dest/f'{i:04d}.json').write_text(gt,encoding='utf8')
    assert len(frames)==100
    (dest/'frames.json').write_bytes(json.dumps(frames,sort_keys=True).encode()+b'\n')


FIELDS={'total.total_price':'Box the total payable amount.',
        'sub_total.subtotal_price':'Box the subtotal.',
        'sub_total.tax_price':'Box the tax amount.',
        'total.cashprice':'Box the cash tendered.',
        'total.changeprice':'Box the change due.'}
def inputs(folder,is_pointer):
    if is_pointer:
        from textPointer import pointer_inputs
        return [dict(id=i,image=r['image'],goals=[r['goal']])for i,r in enumerate(pointer_inputs(folder,500))]
    return [dict(id=i,image=sha256((folder/f'{i:04d}.png').read_bytes()).hexdigest(),goals=list(FIELDS.values())) for i in range(100)]


def reference(t,category):
    result=[]
    size=t['meta']['image_size']
    for l in t['valid_line']:
        if l['category']!=category:continue
        q=[w['quad']for w in l['words']if not w['is_key']]
        if q:
            xs=[v[f'x{i}']/size['width']for v in q for i in range(1,5)]
            ys=[v[f'y{i}']/size['height']for v in q for i in range(1,5)]
            result.append((min(xs),min(ys),max(xs),max(ys)))
    return result

def metric(out,truth):
    if out is None:return 'abstain' if truth else 'reject'
    assert set(out)=={'box'} and set(out['box'])=={'x0','x1','y0','y1'}
    x,y,X,Y=[out['box'][k] for k in ['x0','y0','x1','y1']]
    assert all(type(z)in [float,int]for z in [x,y,X,Y]) and 0<=x<X<=1 and 0<=y<Y<=1
    if not truth:return 'extra'
    for a,b,A,B in truth:
        assert A>a and B>b
        intersection=max(0,min(X,A)-max(x,a))*max(0,min(Y,B)-max(y,b))
        if intersection>=.9*(A-a)*(B-b) and intersection>=.7*(X-x)*(Y-y):return 'hit'
    if any(a<=(x+X)/2<=A and b<=(y+Y)/2<=B for a,b,A,B in truth):return 'boundary'
    return 'wrong'


def prepare_inputs(folder,pointers):
    for part in ['validation','test','pointer']:
        if part!='pointer':prepare(folder,part)
        rows=inputs(pointers if part=='pointer'else folder/part,part=='pointer')
        (folder/(part+'.json')).write_bytes(json.dumps(rows).encode())


def load_rows(path,n):
    rows=[json.loads(b) for b in path.read_bytes().splitlines()]
    assert len(rows)==n and all(type(r['id'])is int and r['id']==i for i,r in enumerate(rows))
    return rows


def audit(folder,pointers,records,part,tool):
    import random
    from collections import defaultdict,Counter
    from textPointer import hit
    pointer=part=='pointer'
    n=500 if pointer else 100
    source=pointers if pointer else folder/part
    design=json.loads((records/'design.json').read_bytes())
    assert design['tasks']==FIELDS and design['revision']==REV
    manifest=inputs(source,pointer)
    assert sha256(json.dumps(manifest).encode()).hexdigest()==design['inputs'][part]
    assert (folder/(part+'.json')).read_bytes()==json.dumps(manifest).encode()
    assert len(set(i['image']for i in manifest))==n
    frozen=load_rows(records/(part+'.jsonl'),n)
    live=load_rows(records/(part+'-tool.jsonl'),n)if tool else None
    if pointer:
        labels=list(map(json.loads,(pointers/'metadata.jsonl').read_bytes().splitlines()))
        prior=list(map(json.loads,(records.parent/'text-pointer-2026-12-15/pointer-11.jsonl').read_bytes().splitlines()))
        assert len(prior)==len(labels)==n
    else:
        import duckdb
        path=folder/(part+'.parquet')
        assert sha256(path.read_bytes()).hexdigest()==FILES[part][2]
        labels=[json.loads(gt)for (gt,)in duckdb.sql('select ground_truth from read_parquet(?)',params=[str(path)]).fetchall()]
        assert len(labels)==n
    groups=defaultdict(lambda:[Counter()for _ in range(4)])
    by_image=[]
    plans=Counter()
    captures=0
    for i,(item,row,t)in enumerate(zip(manifest,frozen,labels)):
        assert set(row)=={'id','image','hashes','plan','rows'} and row['image']==item['image']
        frame=(source/f'{i:04d}.png').read_bytes()
        w,h=[int.from_bytes(frame[k:k+4],'big')for k in (16,20)]
        plan=row['plan']
        assert set(plan)=={'scale','mode','ink'} and type(plan['ink'])is bool
        assert type(plan['scale'])is int and 1<=plan['scale']<=4 and plan['mode']in ['6','11']
        assert len(row['hashes'])==2
        plans['ink' if plan['ink']else plan['mode']]+=1
        for digest,p in zip(row['hashes'],[dict(mode='11',scale=2,ink=False),plan]):
            file=f"{row['image']}-{p['mode']}-{p['scale']}-{int(p['ink'])}.json"
            buf=(folder/'cache'/file).read_bytes()
            assert sha256(buf).hexdigest()==digest
            cache=json.loads(buf)
            assert isinstance(cache.pop('blocks'),list)
            assert cache==dict(p,image=row['image'],width=w*p['scale'],height=h*p['scale'])
        if live is not None:
            a=live[i]
            assert set(a)=={'id','image','rows'} and a['image']==row['image'] and len(a['rows'])==len(row['rows'])
        if pointer:
            assert prior[i]['image']==item['image']and prior[i]['id']==t['id']
            assert row['rows'][0][0]==dict(parsed=prior[i]['parsed'],out=prior[i]['out'])
        assert len(row['rows'])==len(item['goals'])
        wins=[0]*4
        positives=0
        for j,arms in enumerate(row['rows']):
            assert len(arms)==4 and arms[1]['parsed']==arms[2]['parsed']==arms[3]['parsed']
            if plan['mode']=='11':assert arms[2]==arms[3]
            if live is not None:
                got=a['rows'][j]
                assert type(got['captures'])is int and got==dict(captures=int(arms[-1]['parsed']),out=arms[-1]['out']),(part,i,j)
                captures+=got['captures']
            if pointer:
                positive=True
                keys=['all',t['answer_type'],t['category'],'invoice' if t['category'].startswith('invoice_')else 'non_invoice']
            else:
                key=list(FIELDS)[j]
                truth=reference(t,key)
                positive=bool(truth)
                keys=['all',key,'legacy_fields' if j<3 else 'new_fields']
            positives+=int(positive)
            for k,r in enumerate(arms):
                assert set(r)=={'parsed','out'}and type(r['parsed'])is bool and (r['parsed']or r['out']is None)
                out=r['out']
                if pointer:
                    status='hit' if hit(out,t)else 'abstain' if out is None else 'wrong'
                else:
                    status=metric(out,truth)
                wins[k]+=int(status=='hit')
                for key in keys:
                    g=groups[key][k]
                    g['positive' if positive else 'negative']+=1
                    g[status]+=1
        by_image.append([positives,*wins])
    rng=random.Random(20261215)
    samples=[rng.choices(by_image,k=n) for _ in range(10000)]
    def compare(k):
        pairs=[(p[k+1],p[4])for p in by_image]
        diffs=[]
        for batch in samples:
            total=sum(p[0]for p in batch)
            diffs.append(100*sum(p[4]-p[k+1]for p in batch)/total)
        diffs.sort()
        return dict(better=sum(b>a for a,b in pairs),worse=sum(b<a for a,b in pairs),
                    equal=sum(b==a for a,b in pairs),bootstrap_95_pp=[diffs[250],diffs[9749]])
    return dict(groups=groups,plans=plans,paired=[compare(k) for k in range(3)],tool=tool,captures=captures)


def batch_audit(root):
    old=load_rows(root/'test-tool.jsonl',100)
    singles=load_rows(root/'counted.jsonl',100)
    batches=load_rows(root/'batch.jsonl',100)
    plans=load_rows(root/'test.jsonl',100)
    totals=dict(fields=0,single_captures=0,batch_captures=0,single_ocr=0,batch_ocr=0,positions=0)
    for a,b,c,p in zip(old,singles,batches,plans):
        assert set(b)=={'id','image','rows','reads'}
        assert set(c)=={'id','image','captures','reads','pointers'}
        assert c['image']==a['image']==b['image']==p['image']
        assert b['rows']==a['rows'] and len(a['rows'])==len(c['pointers'])==5
        assert c['pointers']==[r['out']for r in a['rows']]==[v[3]['out']for v in p['rows']]
        assert all(type(r['captures'])is int and r['captures']==1 for r in b['rows'])
        assert type(c['captures'])is int and c['captures']==1
        assert type(c['reads'])is type(b['reads'])is int
        assert c['reads']==(1 if p['plan']['ink'] else 2)
        assert b['reads']==5*c['reads']
        totals['single_captures']+=sum(r['captures'] for r in b['rows'])
        totals['batch_captures']+=c['captures']
        totals['single_ocr']+=b['reads']
        totals['batch_ocr']+=c['reads']
        totals['positions']+=sum(r is not None for r in c['pointers'])
        totals['fields']+=len(c['pointers'])
    return totals


if __name__=='__main__':
    import argparse
    if not __debug__:raise RuntimeError('Keep assertions enabled')
    cli=argparse.ArgumentParser()
    cli.add_argument('folder',type=Path)
    cli.add_argument('pointers',type=Path)
    cli.add_argument('--prepare',action='store_true')
    cli.add_argument('--records',type=Path)
    cli.add_argument('--out',type=Path)
    cli.add_argument('--without-tool',action='store_true')
    cli.add_argument('--batch',action='store_true')
    args=cli.parse_args()
    if args.prepare:prepare_inputs(args.folder,args.pointers)
    if args.out:
        seen=set()
        result={}
        for part in ['validation','test','pointer']:
            frames=json.loads((args.folder/(part+'.json')).read_bytes())
            hashes=set(r['image'] for r in frames)
            assert not seen.intersection(hashes)
            seen.update(hashes)
            result[part]=audit(args.folder,args.pointers,args.records,part,
                               part!='validation'and not args.without_tool)
            print(part,result[part]['groups']['all'][-1],flush=True)
        if args.batch:
            assert not args.without_tool
            result['batch']=batch_audit(args.records)
            print('batch',result['batch'])
        with args.out.open('x',encoding='utf8',newline='\n')as f:
            print(json.dumps(result,indent=2,sort_keys=True),file=f)

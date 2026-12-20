"""Recompute the matched swaps, controls, public rewards and endpoint counts."""
from collections import Counter,defaultdict
from hashlib import sha256
from pathlib import Path
import argparse
import json
import math
import re

from browserHighlight import TASKS,events
from textStyle import documents,crossed

BASE=Path(__file__).resolve().parent/'evidence'
PRIOR=BASE/'browser-highlight-2026-12-15'
LAYOUT=BASE/'browser-reorder-2026-12-15'/'dragon-text-geometry.json'
DIGEST=r'[a-f0-9]{64}'


def rows(root,name):
    return [json.loads(line) for line in (root/(name+'.jsonl')).read_bytes().splitlines()]


def index(records,key=lambda r:r['id']):
    table={key(r):r for r in records}
    assert len(table)==len(records)
    return table


def frames(root):
    frames={}
    for name,transfer,negative in [('pairs',False,False),('transfer',True,False),
                                    ('controls',False,True),('holdout-controls',True,True),
                                    ('fresh',False,False),('fresh-controls',False,True)]:
        table=index(rows(root,name),lambda r:(r['arm'],r['id']))
        recipes=list(documents(negative,transfer,name.startswith('fresh')))
        assert len(table)==120 and len(recipes)==(120 if negative else 60)
        for recipe in recipes:
            recipe.pop('html')
            uid=recipe['id']
            r=table['candidate',uid]
            assert all(recipe[k]==r[k] for k in recipe)
            assert all(re.fullmatch(DIGEST,r[k]) for k in ['text','frame'])
            a,b=r['boxes']
            for x,y,u,v in (a,b):
                assert 0<=x<u<=r['width'] and 0<=y<v<=430
            assert a[3]<b[1]
            if not negative:
                old=table['previous',uid]
                assert all(old[k]==r[k] for k in [*recipe,'text','boxes','frame'])
            if r['case'] not in ('swap','duplicate'):
                frames[uid]=r
    assert len(frames)==360
    return frames


def browser(root,images):
    stats={}
    for name in ['pairs','transfer','fresh']:
        counts=Counter()
        table=index(rows(root,name),lambda r:(r['arm'],r['id']))
        for arm in ('previous','candidate'):
            for recipe in documents(False,name=='transfer',name=='fresh'):
                uid=recipe['id']
                r=table[arm,uid]
                counts[arm+'_n']+=1
                if r['status']=='SUCCESS':
                    events(r,r['word'])
                    assert r['selected']==r['word'] and r['saved']==[[r['target'],r['word']]]
                    assert r['receipt']['highlight']['kind']=='style'
                    counts[arm+'_correct']+=1
                else:
                    assert not r['events'] and not r['saved']
                    counts[arm+'_correct']+=0
                if r['case']=='lower':
                    other=table[arm,uid.replace('-lower','-upper')]
                    assert r['text']==other['text'] and r['frame']!=other['frame']
                    counts[arm+'_pairs']+=int(r['status']==other['status']=='SUCCESS')
        stats[name]=counts
    for name in ['controls','holdout-controls','fresh-controls']:
        counts=Counter()
        for r in rows(root,name):
            assert r['status']!='SUCCESS' and not r['saved']
            assert not any(e['submit'] or not e['trusted'] for e in r['events'])
            upper=images[r['id'].rsplit('-',1)[0]+'-upper']
            assert r['text']==upper['text']
            if r['case'] in ('swap','duplicate'):
                assert r['frame']==upper['frame'] and r['boxes']==upper['boxes']
                stream=r['events']
                assert [e['type'] for e in stream[:3]]==['mousedown','mousemove','mouseup']
                assert stream[:3]==upper['events'][:3] and stream[2]['selected']==r['word']
                h=r['receipt']['highlight']
                assert not h['verified'] and not h['selection_verified']
                assert h['entries']==[dict(event='uncertain',release='normal',ack=True)]
            else:
                assert not r['events']
            counts[r['case']]+=1
        stats[name]=counts
    public=index(rows(root,'public'),lambda r:(r['task'],r['seed'],r['arm']))
    old=index(rows(PRIOR,'public'),lambda r:(r['task'],r['seed'],r['arm']))
    assert public.keys()==old.keys() and len(public)==96
    counts=Counter()
    for (task,seed,arm),r in public.items():
        ref=old[task,seed,'candidate']
        assert all(ref[k]==r[k] for k in ['goal','frame','paragraphs','source'])
        assert r['enabled'] and r['status']=='SUCCESS' and r['done'] and r['reward']==1
        pos=0 if task==TASKS[0] else int(re.search(r'\d',r['goal'])[0])-1
        events(r,r['paragraphs'][pos])
        counts[arm]+=1
    stats['miniwob']=counts
    return stats


def pixel(root,name,images):
    records=index(rows(root,name))
    assert images.keys()==records.keys()
    stats=defaultdict(Counter)
    results={}
    for uid,r in images.items():
        p=records[uid]
        assert r['frame']==p['frame']
        if name=='frozen':
            neutral=uid.rsplit('-',1)[0]+'-none'
            assert p['neutral']==images[neutral]['frame']
            assert re.fullmatch(DIGEST,p['ocr']) and p['ocr']==records[neutral]['ocr']
        else:
            assert p['captures']==1
        span=p['span']
        if span is not None:
            assert len(span)==2 and all(set(point)=={'x','y'} and
                all(0<=v<=1 for v in point.values()) for point in span)
        group='fresh' if uid.startswith('fresh-') else 'transfer' if uid.startswith('new-') else 'pairs'
        for key in [group,'all','style/'+r['style']]:
            counts=stats[key]
            if r['case'] in ('none','both'):
                counts['negative']+=1
                counts['false_proposal']+=int(span is not None)
                continue
            counts['total']+=1
            x,y,u,v=r['boxes'][r['target']]
            hit=bool(span and all(y<=point['y']*430<=v for point in span) and
                     max(abs(point['x']*r['width']-edge) for point,edge in zip(span,[x,u]))<=9)
            counts['correct']+=int(hit)
            counts['wrong']+=int(span is not None and not hit)
            counts['abstain']+=int(span is None)
            results[uid]=hit
            if r['case']=='lower':
                counts['paired']+=int(hit and results[uid.replace('-lower','-upper')])
    return stats

def drag(root,source,mode):
    from io import BytesIO
    from PIL import Image
    prior=index(rows(PRIOR,'entry' if mode=='entry' else 'dragon'))
    layout=index(json.loads(LAYOUT.read_bytes())['manifest'])
    current=index(rows(root,mode))
    assert current.keys()==layout.keys()==prior.keys()=={p.stem for p in (source/'tasks').glob('*.json')}
    assert len(layout)==250
    tasks=sha256()
    result=defaultdict(Counter)
    for uid,image in sorted(layout.items()):
        raw=(source/'tasks'/(uid+'.json')).read_bytes()
        tasks.update(raw)
        t,=json.loads(raw)
        assert uid==t['image_id'] and t['ordered'] is False and t['domain']=='text_highlight'
        picture=(source/'images'/(uid+'.jpg')).read_bytes()
        assert sha256(picture).hexdigest()==image['image_sha256']
        w,h=image['width'],image['height']
        a,b=t['start_bbox'],t['end_bbox']
        def hit(pair):
            if pair is None:
                return False
            p,q=pair
            for x,y in pair:
                assert type(x) is type(y) is int and 0<=x<w and 0<=y<h
            def inside(p,rect):
                return rect[0]<=p[0]<=rect[2] and rect[1]<=p[1]<=rect[3]
            return (inside(p,a) and inside(q,b)) or (inside(p,b) and inside(q,a))
        r=current[uid]
        if mode=='entry':
            with Image.open(BytesIO(picture)) as original:
                assert original.size==(w,h)
                frame=original.convert('RGB')
            if w>1600:
                frame=frame.resize((1600,max(1,int(h*(1600/w)))),Image.Resampling.LANCZOS)
            buf=BytesIO()
            frame.save(buf,format='PNG')
            assert sha256(buf.getvalue()).hexdigest()==r['frame']
            assert r['captures'] in [0,1]
            span=r['span']
            if span is not None:
                assert len(span)==2 and r['captures']==1
                for point in span:
                    assert set(point)=={'x','y'} and all(0<=n<1 for n in point.values())
            caret=None if span is None else [[math.floor(p['x']*w+.5),math.floor(p['y']*h+.5)] for p in span]
            parsed=r['captures']
        else:
            caret,parsed=r['caret'],int(r['kind'] is not None)
            assert caret is None or parsed
        old,new=hit(prior[uid]['caret']),hit(caret)
        row=Counter(n=1,parsed=parsed,correct=int(new),previous=int(old),proposed=int(caret is not None),
                    abstain=int(caret is None),wrong=int(caret is not None and not new),
                    previous_proposed=int(prior[uid]['caret'] is not None),gain=int(new and not old),loss=int(old and not new))
        for group in ['all','scaled' if w>1600 else 'native','type/'+t['metadata']['selection_type']]:
            result[group].update(row)
    assert tasks.hexdigest()==json.loads((PRIOR/'dragon.json').read_bytes())['tasks_sha256']
    return result


def mix(root):
    expected=list(crossed())
    records=index(rows(root,'mix'))
    predictions=index(rows(root,'mix-pixel'))
    assert len(records)==len(expected)==len(predictions)==96
    stats=Counter()
    pairs=defaultdict(list)
    for recipe in expected:
        recipe.pop('html')
        uid=recipe['id']
        r,p=records[uid],predictions[uid]
        assert all(r[k]==recipe[k] for k in recipe)
        assert r['frame']==p['frame'] and p['captures']==1
        assert len(r['boxes'])==4 and all(0<=x<u<=760 and 0<=y<v<=430 for x,y,u,v in r['boxes'])
        family=uid.rsplit('-',1)[0]
        ref=records[family+'-0']
        assert all(r[k]==ref[k] for k in ['text','boxes','frame'])
        if r['target']==-1:
            assert r['status']!='SUCCESS' and not r['saved'] and not r['events']
            stats['negative']+=1
            stats['false_proposal']+=int(p['span'] is not None)
            continue
        stats['positive']+=1
        if r['status']=='SUCCESS':
            events(r,r['word'])
            assert r['saved']==[[r['target'],r['word']]]
            stats['browser_correct']+=1
        else:
            assert not r['saved'] and not any(e['submit'] for e in r['events'])
        x,y,u,v=r['boxes'][r['target']]
        span=p['span']
        if span is not None:
            assert len(span)==2 and all(0<=t['x']<=1 and 0<=t['y']<=1 for t in span)
        ok=bool(span and all(y<=t['y']*430<=v for t in span) and
                max(abs(t['x']*760-edge) for t,edge in zip(span,[x,u]))<=9)
        stats['pixel_correct']+=int(ok)
        stats['pixel_wrong']+=int(not ok and span is not None)
        stats['pixel_abstain']+=int(span is None)
        pairs[family].append(ok)
    stats['pixel_pairs']=sum(all(pair) for pair in pairs.values())
    return stats


def sample_score(root,source):
    from PIL import Image
    import random
    manifest=json.loads((root/'sample.json').read_bytes())
    layout=index(manifest)
    public=json.loads(LAYOUT.read_bytes())['manifest']
    public_ids={r['id'] for r in public}
    public_hashes={r['image_sha256'] for r in public}
    records=index(rows(root,'sample-predictions'))
    assert len(layout)==256 and records.keys()==layout.keys() and not (public_ids & records.keys())
    assert len({r['jpg'][2] for r in manifest})==len(layout)
    assert not (public_hashes & {r['jpg'][2] for r in manifest})
    assert [r['jpg'][0] for r in manifest]==sorted(r['jpg'][0] for r in manifest)
    results=defaultdict(Counter)
    deltas=[]
    for uid,r in layout.items():
        image=source/'images'/(uid+'.jpg')
        task=source/'tasks'/(uid+'.json')
        for key,file in [('jpg',image),('json',task)]:
            start,n,digest=r[key]
            assert start%512==0 and n==file.stat().st_size and sha256(file.read_bytes()).hexdigest()==digest
        predictions=records[uid]
        assert re.fullmatch(DIGEST,predictions['ocr'])
        with Image.open(image) as im:
            w,h=im.size
            assert (w,h)==(predictions['width'],predictions['height'])
        tasks=json.loads(task.read_bytes())
        assert len(predictions['pairs'])==len(tasks)==10
        delta=0
        for t,pair in zip(tasks,predictions['pairs']):
            assert t['domain']=='text_highlight' and t['ordered'] is False and t['image_id']==uid
            a,b=t['start_bbox'],t['end_bbox']
            def hit(prediction):
                assert set(prediction)=={'kind','caret'}
                if prediction['caret'] is None:
                    return False
                assert prediction['kind']
                p,q=prediction['caret']
                for x,y in (p,q):
                    assert type(x) is type(y) is int and 0<=x<w and 0<=y<h
                def inside(p,rect):
                    return rect[0]<=p[0]<=rect[2] and rect[1]<=p[1]<=rect[3]
                return (inside(p,a) and inside(q,b)) or (inside(p,b) and inside(q,a))
            old,new=map(hit,pair)
            delta+=int(new)-int(old)
            row=Counter(n=1,previous=int(old),correct=int(new),gain=int(new and not old),loss=int(old and not new))
            for key,arm in zip(['previous','new'],pair):
                row[key+'_wrong']=int(arm['caret'] is not None)-row['previous' if key=='previous' else 'correct']
                row[key+'_abstain']=int(arm['caret'] is None)
                row[key+'_parsed']=int(arm['kind'] is not None)
            for group in ['all','type/'+t['metadata']['selection_type']]:
                results[group].update(row)
        deltas.append(delta)
    # Keep the ten tasks on each screenshot together when resampling.
    rng=random.Random(15122026)
    samples=sorted(sum(rng.choices(deltas,k=len(deltas)))*100/results['all']['n'] for _ in range(10000))
    return dict(scores=results,documents=len(deltas),better=sum(x>0 for x in deltas),
                worse=sum(x<0 for x in deltas),same=deltas.count(0),
                document_bootstrap_95_pp=[samples[250],samples[9749]])


def main():
    if not __debug__:
        raise RuntimeError('Keep assertions enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('--records',type=Path,required=True)
    parser.add_argument('--source',type=Path,help='Optional public text_highlight directory')
    parser.add_argument('--inputs',type=Path,help='Write RGB replay inputs only')
    parser.add_argument('--out',type=Path)
    parser.add_argument('--sample',type=Path,help='Additional fixed public document sample')
    args=parser.parse_args()
    root=args.records
    images=frames(root)
    if args.inputs:
        with args.inputs.open('x',encoding='utf8',newline='\n') as out:
            for r in images.values():
                print(json.dumps({k:r[k] for k in ['id','frame','goal']}),file=out)
        return
    result={'browser':browser(root,images),'mix':mix(root)}
    for k in ['pixel','frozen']:
        result[k]=pixel(root,k,images)
        print(k,dict(result[k]['all']))
    if args.source:
        for k in ['entry','raw']:
            result[k]=drag(root,args.source,k)
            print(k,dict(result[k]['all']))
    if args.sample:
        result['sample']=sample_score(root,args.sample)
        print('sample',dict(result['sample']['scores']['all']))
    if args.out:
        with args.out.open('x',encoding='utf8',newline='\n') as out:
            print(json.dumps(result,indent=2,sort_keys=True),file=out)


if __name__=='__main__':
    main()

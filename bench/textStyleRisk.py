"""Out-of-sample selective prediction study for read-only optical ranges.
Fit on two known slices. Decisions use parser kind and local OCR evidence only.
A cost of k means one wrong proposal cancels the benefit of k correct ones.
"""
import argparse
from collections import Counter,defaultdict
from hashlib import sha256
import json
from pathlib import Path

from textStyleAudit import LAYOUT,index,rows,sample_score


def features(pred,words):
    # Do not use task metadata, the target boxes, or the baseline decision.
    (x,y),(u,v)=pred['caret']
    def nearest(a,b,end):
        side='x1' if end else 'x0'
        def distance(word):
            box=word['bbox']
            return abs((box['y0']+box['y1'])/2-b)*3+abs(box[side]-a)
        return min(words,key=distance)
    first,last=nearest(x,y,False),nearest(u,v,True)
    c=min(first['confidence'],last['confidence'])
    same_line=abs(y-v)<max(1,(first['bbox']['y1']-first['bbox']['y0'])/2)
    return pred['kind'],int(c>=85),int(same_line)


def stats(records,source,cache):
    report=sample_score(records,source)
    examples=[]
    images=index(json.loads((records/'sample.json').read_bytes()))
    for row in rows(records,'sample-predictions'):
        uid=row['id']
        raw=json.loads((cache/(uid+'.jpg.json')).read_bytes())
        assert raw['sha256']==images[uid]['jpg'][2]
        blocks=raw['blocks']
        assert sha256(json.dumps(blocks,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()==row['ocr']
        words=[w for block in blocks for par in block['paragraphs'] for line in par['lines'] for w in line['words']]
        queries=json.loads((source/'tasks'/(uid+'.json')).read_bytes())
        for i,(_,new) in enumerate(row['pairs']):
            if new['caret'] is None:
                continue
            key=features(new,words)
            p,q=new['caret']
            a,b=queries[i]['start_bbox'],queries[i]['end_bbox']
            def hit(pt,box):
                return box[0]<=pt[0]<=box[2] and box[1]<=pt[1]<=box[3]
            correct=(hit(p,a) and hit(q,b)) or (hit(p,b) and hit(q,a))
            examples.append((key,correct))
    count=report['scores']['all']
    assert len(examples)==count['correct']+count['new_wrong']
    assert sum(ok for _,ok in examples)==count['correct']
    return report,examples


def fit(examples):
    # Shrink small strata to their parser-kind mean, equivalent to 24 observations.
    bins=defaultdict(Counter)
    for key,ok in examples:
        for bucket in (key,key[:1]):
            bins[bucket].update(n=1,hit=int(ok))
    estimates={}
    for key,row in sorted(bins.items()):
        if len(key)!=3:
            continue
        prior=bins[key[:1]]
        mu=(prior['hit']+1)/(prior['n']+2)
        estimates['/'.join(map(str,key))]=dict(row,p=(row['hit']+24*mu)/(row['n']+24))
    return estimates


def policy(examples,model,cost,n=2560):
    right=wrong=0
    for key,ok in examples:
        p=model.get('/'.join(map(str,key)),{}).get('p',0)
        if cost is None or p>cost/(cost+1):
            right+=int(ok)
            wrong+=int(not ok)
    return dict(correct=right,wrong=wrong,abstain=n-right-wrong)


def run(root,workspace):
    sets=[(root/'first-sample/recheck','train','blocks'),(root,'hold','holdblocks'),
          (root/'third','third','thirdblocks')]
    prior=json.loads(LAYOUT.read_bytes())['manifest']
    ids={r['id'] for r in prior}
    hashes={r['image_sha256'] for r in prior}
    last=0
    for folder,_,_ in sets:
        for r in json.loads((folder/'sample.json').read_bytes()):
            assert r['id'] not in ids and r['jpg'][2] not in hashes and r['jpg'][0]>last
            last=r['jpg'][0]
            ids.add(r['id'])
            hashes.add(r['jpg'][2])
    def load(triple):
        wd,src,cache=triple
        return stats(wd,workspace/('sty-'+src),workspace/('sty-'+cache))
    model=fit(load(sets[0])[1]+load(sets[1])[1])
    report,held=load(sets[2])
    policies={'all':policy(held,model,None)}
    for cost in [1,2,3,4,5,6,7,8,9,10]:
        policies[str(cost)]=policy(held,model,cost)
    return dict(calibration_documents=512,evaluation_documents=256,distinct_images=len(ids),
                model=model,third=report,policies=policies)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Keep assertions enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('records',type=Path)
    parser.add_argument('workspace',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    result=run(args.records,args.workspace)
    print(result['third']['scores']['all'])
    print(result['policies'])
    with args.output.open('x',encoding='utf8',newline='\n') as f:
        print(json.dumps(result,indent=2,sort_keys=True),file=f)

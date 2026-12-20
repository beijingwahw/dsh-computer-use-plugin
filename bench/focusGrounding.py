"""Pair views on exactly the same first proposals. Keep labels in the scorer."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess

from contextGrounding import load, digest, COMMIT, IMAGES, LABELS


def manifest(dist):
    base=json.loads((dist/'.manifest.json').read_bytes())['contentDigest']
    return { 'digest': base, 'host':digest(Path(__file__).with_suffix('.mjs')),
             'predictor': {name:digest(dist/name) for name in
              ['vlm/pointGrounding.js','perceptualHash.js','vlm/focusView.js','vlm/focusAxis.js'] if (dist/name).is_file()} }


def corpus(root):
    return load(root,'OSWorld-G.json')


def batch(dist,phase,inputs,dest,saved=None):
    header={'phase':phase, 'commit':COMMIT,'labels':LABELS['OSWorld-G.json'],'images':IMAGES,
            'program':manifest(dist),'previous':digest(saved) if saved else None}
    prior=[]
    if saved:
        records=[json.loads(line) for line in saved.read_bytes().splitlines()]
        assert records[0]['phase']==('base' if phase=='compare' else 'compare')
        prior=records[1:]
        assert len(prior)==len(inputs)
    if dest.exists():
        assert dest.read_bytes().endswith(b'\n')
        checkpoint=[json.loads(line) for line in dest.read_bytes().splitlines()]
        assert checkpoint[0]==header and len(checkpoint)<=len(inputs)+1
        assert all(row['row']==i for i,row in enumerate(checkpoint[1:]))
        begin=len(checkpoint)-1
    else:
        dest.write_bytes((json.dumps(header)+'\n').encode())
        begin=0
    if begin==len(inputs):return
    cmd=['node',str(Path(__file__).with_suffix('.mjs')),str(dist),phase]
    with dest.open('a',encoding='utf8',newline='\n') as f, subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as agent:
        try:
            for i in range(begin,len(inputs)):
                path,task=inputs[i]
                image=path.read_bytes()
                request=dict(image=base64.b64encode(image).decode('ascii'),instruction=task)
                if prior:
                    assert prior[i]['row']==i
                    request['saved']=prior[i]
                agent.stdin.write((json.dumps(request)+'\n').encode())
                agent.stdin.flush()
                result=json.loads(agent.stdout.readline())
                row={**(prior[i] if prior else {}),**result,'row':i}
                assert row['instruction']==hashlib.sha256(task.encode()).hexdigest() and row['frame']==hashlib.sha256(image).hexdigest()
                if phase=='audit': assert row==prior[i]
                print(json.dumps(row,separators=(',',':')),file=f,flush=True)
                if i%25==0 or i==len(inputs)-1:print(phase,i+1,len(inputs),flush=True)
            agent.stdin.close()
            assert agent.wait(timeout=15)==0
        finally:
            if agent.poll() is None:agent.kill()


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('phase',choices=['base','compare','audit'])
    p.add_argument('root',type=Path)
    p.add_argument('dist',type=Path)
    p.add_argument('dest',type=Path)
    p.add_argument('--saved',type=Path)
    args=p.parse_args()
    if not __debug__ or bool(args.saved)!=(args.phase!='base'):
        p.error('Enable assertions. Compare and audit require --saved.')
    inputs=[(args.root/'images'/r['image_path'],r['instruction']) for r in corpus(args.root)]
    assert len(inputs)==564
    batch(args.dist,args.phase,inputs,args.dest,args.saved)

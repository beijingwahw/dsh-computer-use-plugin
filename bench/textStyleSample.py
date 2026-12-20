"""Independent, deterministic sample from a pinned public training archive.
Fetch only an image prefix and the task suffix. Never extract tar paths.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import tarfile
import time
import urllib.request

REV='3451c1fc3543c18fc3361a32bfe1f12cc69b64b5'
URL=f'https://huggingface.co/datasets/Hcompany/DragOn/resolve/{REV}/train/text_highlight.tar'
SIZE=29874024960
FIRST_TASK=29210886656
CHUNK=8*1024*1024
N=256


def fetch(i,n):
    for retry in range(4):
        try:
            request=urllib.request.Request(URL,headers={'Range':f'bytes={i}-{i+n-1}'})
            with urllib.request.urlopen(request,timeout=75) as r:
                assert r.status==206 and r.getheader('Content-Range')==f'bytes {i}-{i+n-1}/{SIZE}'
                b=r.read(n+1)
                assert len(b)==n
                return b
        except (OSError,AssertionError):
            if retry==3:
                raise
            time.sleep(2**retry)


def members(data,absolute,kind):
    for k in range(0,len(data)-511,512):
        if data[k+257:k+262]!=b'ustar':
            continue
        info=tarfile.TarInfo.frombuf(data[k:k+512],'utf-8','strict')
        match=re.fullmatch(r'text_highlight/'+kind+r'/([a-f0-9-]{36})\.(jpg|json)',info.name)
        if info.isreg() and match:
            assert match[2]==('jpg' if kind=='images' else 'json')
            assert 0<info.size<4*1024*1024
            yield match[1],absolute+k+512,info.size


def collect(folder,advance=0):
    images,tasks=folder/'images',folder/'tasks'
    for p in [images,tasks]:
        p.mkdir(parents=True,exist_ok=True)
    order={}
    skip=N*advance
    def chunk(i):
        return fetch(i,min(CHUNK+8192,SIZE-i))
    with ThreadPoolExecutor(max_workers=4) as pool:
        prefix=range(0,12*(advance+1)*CHUNK,CHUNK)
        for i,data in zip(prefix,pool.map(chunk,prefix)):
            for uid,offset,n in members(data,i,'images'):
                if len(order)>=N or offset>=i+CHUNK+512:
                    break
                if skip:
                    skip-=1
                    continue
                assert uid not in order
                k=offset-i
                raw=data[k:k+n] if k+n<=len(data) else fetch(offset,n)
                assert raw[:2]==b'\xff\xd8' and len(raw)==n
                (images/(uid+'.jpg')).write_bytes(raw)
                order[uid]=dict(id=uid,jpg=[offset,n,sha256(raw).hexdigest()])
        assert len(order)==N
        print('images',len(order),flush=True)
        def taskblock(i):
            data=chunk(i)
            for uid,offset,n in members(data,i,'tasks'):
                if offset>=i+CHUNK+512 or uid not in order:
                    continue
                k=offset-i
                raw=data[k:k+n] if k+n<=len(data) else fetch(offset,n)
                assert len(raw)==n
                entries=json.loads(raw)
                assert len(entries)==10 and all(t['image_id']==uid and t['domain']=='text_highlight' and
                                                t['ordered'] is False for t in entries)
                (tasks/(uid+'.json')).write_bytes(raw)
                order[uid]['json']=[offset,n,sha256(raw).hexdigest()]
        for i,_ in enumerate(pool.map(taskblock,range(FIRST_TASK,SIZE,CHUNK))):
            if i%10==9:
                print('chunks',i+1,'matched',sum('json'in v for v in order.values()),flush=True)
    assert all('json' in v for v in order.values())
    return list(order.values())


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Keep assertions enabled')
    parser=argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('out',type=Path)
    part=parser.add_mutually_exclusive_group()
    part.add_argument('--next',action='store_const',const=1,default=0,help='Skip the first 256 images')
    part.add_argument('--third',dest='next',action='store_const',const=2,help='Skip the first 512 images')
    args=parser.parse_args()
    result=collect(args.folder,args.next)
    with args.out.open('x',encoding='utf8',newline='\n') as out:
        print(json.dumps(result,indent=2),file=out)
    print('documents',len(result))

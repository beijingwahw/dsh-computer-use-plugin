"""Paired, offline sortable evaluation. Only the original goal reaches the agent.
Observe trusted input and original element identities independently of the agent.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
from itertools import combinations
import json
from pathlib import Path
import re
import tempfile
import time

from browserCatalog import inventory
from browserPanels import host, start, receive, send, digest

TASKS=('drag-items','drag-items-grid','drag-sort-numbers')
SORT='Sort the numbers in increasing order, starting with the lowest number at the top of the list.'
WATCH="""()=>{
  const list=document.querySelector('ul,ol'),ids=[...list.children];
  window.readList=()=>[...list.children].map(e=>ids.indexOf(e));
  window.events=[];
  for(const type of ['mousedown','mousemove','mouseup','click'])window.addEventListener(type,e=>{
    if(type==='mousemove'&&!e.buttons)return;
    const row={type,trusted:e.isTrusted,id:ids.indexOf(e.target.closest('li')),x:e.clientX,y:e.clientY,
      submit:e.target.matches('button'),order:readList()};
    events.push(row);
    if(type==='mouseup')setTimeout(()=>row.after=readList(),0);
  },true);
  return ids.map(e=>e.innerText.trim());
}"""


def command(page,goal,**opts):
    return dict(dict(page=page.url,goal=goal,reorder=True,sequence=True,steps=20,
                     grant=True,mode='execute',text=True,literals=[goal]),**opts)


def ask(page,pipe,goal,**opts):
    began=time.monotonic()
    send(pipe,command(page,goal,**opts))
    r=receive(pipe)
    assert r['method']=='result'
    return dict(status=r['status'],summary=r['summary'],receipt=r.get('receipt') or {},
                preview=r.get('reorder'),steps=r.get('steps',0),ms=round(1000*(time.monotonic()-began)))


def public(args,stack,page,agent,log):
    root,_,files=inventory()
    previous=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(previous)['ready']
    for i,task in enumerate(TASKS):
        path=root/files[task]
        for seed in range(args.seed,args.seed+args.count):
            arms=[('previous',previous),('candidate',agent)]
            for arm,pipe in arms[::1 if (i+seed)%2 else -1]:
                page.goto(path.as_uri())
                page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
                page.wait_for_function('WOB_TASK_READY===true')
                goal=page.evaluate("core.getUtterance()")
                assert isinstance(goal,str) and not page.evaluate('WOB_DONE_GLOBAL')
                before=page.evaluate(WATCH)
                frame=digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160)))
                enabled=arm=='candidate' or not args.ablation
                result=ask(page,pipe,goal,reorder=enabled,reorderSubmit=True)
                page.wait_for_timeout(100)
                events,after,done,reward=page.evaluate('[events,readList(),WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                log(dict(result,task=task,seed=seed,arm=arm,enabled=enabled,source=digest(path.read_bytes()),
                         goal=goal,frame=frame,before=before,after=after,events=events,done=done,reward=reward))
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def minimum(permutation):
    for n in range(len(permutation),0,-1):
        if any(list(t)==sorted(t) for t in combinations(permutation,n)):
            return len(permutation)-n
    raise ValueError('Empty permutation')


def validate_receipt(receipt,n,submit):
    assert receipt['verified'] is True and receipt['moves']==n and receipt['submit']==submit
    assert len(receipt['entries'])==n+(submit!='none')
    for i,e in enumerate(receipt['entries']):
        assert e['event']=='observed' and e['release']=='normal' and e['ack'] is True
        if i==n:
            assert e['samples']==[] and 'from' not in e and 'to' not in e
            continue
        samples=e['samples']
        a,b=e['from'],e['to']
        assert a!=b and len(samples) in (2,4) and samples[0]==a and samples[-1]==b
        if len(samples)==4:
            neighbor=b-1 if a<b else b+1
            assert samples[1] in [a,neighbor] and samples[2] in [a,b,neighbor]


def check_order(row,want,submit,source=None):
    n=minimum(want)
    receipt=row['receipt']['reorder']
    assert row['steps']==n+(submit!='none') and row['receipt']['event']=='observed'
    validate_receipt(receipt,n,submit)
    events=list(row['events'])
    assert all(e['trusted'] is True for e in events)
    order=list(range(len(want)))
    for step in receipt['entries'][:n]:
        down=events.pop(0)
        assert down['type']=='mousedown' and down['order']==order
        assert down['id']==order[step['from']] and (source is None or down['id']==source)
        for slot in step['samples']:
            move=events.pop(0)
            assert move['type']=='mousemove'
            # The next capture-phase event sees the previous widget update.
            current=events[0]['order']
            assert [i for i in current if i!=-1]==order and current.count(-1)==1
            assert [i for i in current if i!=down['id']].index(-1)==slot
        up=events.pop(0)
        assert up['type']=='mouseup' and up['id']==down['id'] and [move['x'],move['y']]==[up['x'],up['y']]
        order.insert(step['to'],order.pop(step['from']))
        assert up['after']==order
        if events and events[0]['type']=='click':
            assert not events.pop(0)['submit']
    if submit!='none':
        assert [e['type'] for e in events]==['mousedown','mouseup','click']
        assert all(e['order']==want and e['submit'] for e in events)
    else:
        assert not events
    assert order==want==row['after']


def expected(row):
    names=row['before']
    order=list(range(len(names)))
    if row['task']==TASKS[2]:
        assert row['goal']==SORT and len(names)==4
        return sorted(order,key=lambda i:int(names[i])), 'implicit', None
    assert len(names)==(9 if row['task']==TASKS[1] else 5)
    item,suffix=row['goal'][5:-1].split(' ',1)
    assert names.count(item)==1
    origin=names.index(item)
    if 'by one' in suffix:
        stride=3 if len(names)==9 else 1
        dest=origin+dict(up=-stride,down=stride,left=-1,right=1)[suffix.split()[0]]
    elif suffix.endswith('position'):
        dest=int(suffix.split()[2][0])-1
    elif len(names)==5:
        dest={'to the top':0,'to the bottom':4}[suffix]
    else:
        dest=['top left','top center','top right','center left','center','center right',
              'bottom left','bottom center','bottom right'].index(suffix[7:])
    assert 0<=dest<len(names) and origin!=dest
    order.insert(dest,order.pop(origin))
    return order,'none',origin


def audit(records):
    indexed={(r['arm'],r['task'],r['seed']):r for r in records}
    seeds=sorted({r['seed'] for r in records})
    assert len({r['enabled'] for r in records if r['arm']=='previous'})==1
    assert seeds==list(range(seeds[0],seeds[-1]+1)) and len(indexed)==len(records)==6*len(seeds)
    stats=Counter()
    for task in TASKS:
        for seed in seeds:
            old,new=[indexed[a,task,seed] for a in ('previous','candidate')]
            assert all(old[k]==new[k] for k in ['source','goal','before','frame'])
            assert not old['events'] and old['status']!='SUCCESS' and not old['done'] and old['reward']==0
            assert old['after']==list(range(len(old['before']))) and new['enabled'] is True
            assert all(re.fullmatch('[a-f0-9]{64}',new[k]) for k in ('source','frame'))
            want,submit,source=expected(new)
            if new['status']=='SUCCESS':
                assert new['done'] is True and new['reward']==1
                check_order(new,want,submit,source)
                info=new['receipt']['reorder']
                assert info['columns']==(3 if task==TASKS[1] else 1)
                stats[task]+=1
                stats['drops']+=minimum(want)
                stats['corrected']+=sum(len(e['samples'])==4 for e in info['entries'])
                stats['submits']+=submit!='none'
            else:
                assert not new['done'] or new['reward']!=1
                stats['failures']+=1
    return dict(pairs=3*len(seeds),previous=0,candidate=sum(stats[k] for k in TASKS),
                seeds=seeds,counts=stats)


def catalog(records):
    from browserFigure import catalog_audit
    report=catalog_audit(records)
    report.pop('figure_gains')
    report['reorder_gains']=sum(d['task'] in TASKS and d['after']=='full' for d in report['differences'])
    for r in records:
        if r.get('reorder'):
            assert r['task'] in TASKS and r['arm']=='candidate'
        if r['task'] in TASKS and r['passed']:
            implicit=r['task']==TASKS[2]
            validate_receipt(r['reorder'],r['steps']-1 if implicit else 1,'implicit' if implicit else 'none')
    return report


def fixture(version,names,width=1,script='',button='Submit'):
    cells=''.join(f'<li>{name}</li>' for name in names)
    extra=f'<button type="button">{button}</button>' if button else ''
    return f"""<!doctype html><meta charset="utf-8">
    <script src="jquery/jquery.min.js"></script><script src="{version}/jquery-ui.min.js"></script>
    <style>
    body{{font:15px Arial;margin:28px}}
    ol{{width:{width*108}px;list-style:none;margin:0;padding:0;display:flow-root}}
    li{{{'float:left;' if width>1 else ''}background:#cdf;width:100px;height:35px;text-align:center;line-height:35px;margin:4px}}
    button{{margin:10px;width:120px;height:36px}}
    </style>
    <ol>{cells}</ol>{extra}
    <script>
    const list=document.querySelector('ol'),button=document.querySelector('button');
    $(list).sortable();
    window.saved=[];
    if(button)button.onclick=()=>saved.push([...list.children].map(e=>e.innerText));
    {script}
    </script>"""


def open_fixture(temp,page,names,version='1.14.2',**opts):
    file=temp/'list.html'
    file.write_text(fixture(version,names,**opts),encoding='utf8')
    page.goto(file.as_uri())
    assert page.evaluate('$.ui.version')==version
    return page.evaluate(WATCH)


def observe(page):
    page.wait_for_timeout(60)
    events,after,saved=page.evaluate('[events,readList(),saved]')
    return dict(events=events,after=after,saved=saved)


def controls(temp,page,agent,log):
    names=['33','12','-5','0']
    for case,opts in [('budget',dict(steps=1)),('grant',dict(grant=False)),('sequence',dict(sequence=False)),
                      ('permission',dict(reorder=False)),('preview',dict(mode='preview')),
                      ('preview-implicit',dict(mode='preview',reorderSubmit=True)),('bare',{}),('explicit',{}),
                      ('missing-button',dict(reorderSubmit=True)),('ambiguous',dict(reorderSubmit=True))]:
        before=open_fixture(temp,page,names,button='' if case=='missing-button' else 'Submit',
            script="document.body.append(button.cloneNode(true))" if case=='ambiguous' else '')
        goal=SORT if case.startswith('preview') or case in ['bare','ambiguous','missing-button'] else 'Sort numbers in ascending order and click Submit.'
        row=dict(ask(page,agent,goal,**opts),case=case,before=before,**observe(page))
        if case.startswith('preview'):
            ok=row['status']=='SUCCESS' and not row['events'] and row['preview']['required_steps']==2+int(case.endswith('implicit'))
        elif case in ['bare','explicit']:
            ok=row['status']=='SUCCESS' and len(row['saved'])==(case=='explicit')
            if ok:
                check_order(row,[2,3,1,0],'explicit' if case=='explicit' else 'none')
        else:
            ok=row['status']!='SUCCESS' and not row['events']
        log(dict(row,passed=ok))
    for case,script in {
        'duplicate':'list.lastChild.textContent="Ada"',
        'changed-text':'list.lastChild.textContent="Pay"',
        'duplicate-list':'document.body.append(list.cloneNode(true))',
        'unsafe-child':'list.lastChild.innerHTML="<a href=#>Link</a>"',
        'disabled':'$(list).sortable("disable")',
        'invisible':'list.firstChild.style.opacity=0',
        'paint':'document.body.insertAdjacentHTML("beforeend","<span style=\\"position:fixed;inset:0;z-index:99;pointer-events:none\\">cover</span>")',
        'interceptor':'document.body.insertAdjacentHTML("beforeend","<div style=\\"position:fixed;inset:0;z-index:99\\"></div>")',
        'layout':'list.lastChild.style.width="91px"',
        'rtl':'list.dir="rtl"',
        'button-form':'const f=document.createElement("form");document.body.append(f);f.append(button)',
        'button-label':'button.setAttribute("aria-label","Other")',
        'misleading':'button.textContent="Pay"',
        'handler':'list.firstChild.addEventListener("mousedown",()=>{})',
        'replaced':'$(list).on("sortstop",()=>list.lastChild.replaceWith(list.lastChild.cloneNode(true)))',
        'reverted':'$(list).on("sortstop",()=>list.insertBefore(list.lastChild,list.firstChild))',
        'stale':'$(list).on("sortstop",()=>button.onclick=()=>saved.push("other"))',
        'foreign':'$(list).on("sortstop",()=>list.firstChild.textContent="8")',
        'untrusted':'$(list).one("sortstart",()=>list.dispatchEvent(new MouseEvent("mousemove",{bubbles:true})))',
        'no-slot':'$(list).one("sortstart",(e,ui)=>ui.placeholder.removeClass("ui-sortable-placeholder"))',
    }.items():
        is_sort=case in ['button-form','button-label','misleading','stale','foreign']
        before=open_fixture(temp,page,names if is_sort else ['Ada','Grace','Lin'],script=script)
        row=dict(ask(page,agent,SORT if is_sort else 'Drag Ada to the bottom.',reorderSubmit=True),
                 case=case,before=before,**observe(page))
        count=1 if case in ['replaced','reverted','stale','foreign','untrusted','no-slot'] else 0
        down=sum(e['type']=='mousedown' for e in row['events'])
        up=sum(e['type']=='mouseup' for e in row['events'])
        log(dict(row,passed=down==up==count and row['status']!='SUCCESS' and not row['saved']))


def faults(temp,stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    for drop in [None,*range(1,7)]:
        # Wrap from the last column to the first one in the following row.
        before=open_fixture(temp,page,['A','B','C','D','E','F'],width=3)
        send(pipe,command(page,'Drag C to the 4th position.'))
        sent=[]
        for _ in range(2400):
            cmd=receive(pipe)
            if cmd['method']=='result':
                break
            response=session.send(cmd['method'],cmd.get('params',{}))
            if cmd['method'].startswith('Input.'):
                sent.append(cmd['params']['type'])
                if len(sent)==drop:
                    send(pipe,{'error':True})
                    continue
            send(pipe,{'value':response})
        else:
            raise AssertionError('Unbounded transport')
        row=dict(cmd,case=drop,before=before,**observe(page))
        ok=(sent.count('mousePressed')==sent.count('mouseReleased')==1 and sent[-1]=='mouseReleased' and
            (row['status']=='SUCCESS')==(drop is None) and not row['saved'] and
            len(sent)==(6 if drop is None else min(6,drop+1)))
        if drop is None:
            assert len(sent)==6
            check_order(row,[0,1,3,2,4,5],'none',2)
        log(dict(row,passed=ok,sent=sent))
    for drop in [5,6]:
        before=open_fixture(temp,page,['3','1','2'])
        send(pipe,command(page,SORT,reorderSubmit=True))
        sent=[]
        for _ in range(2400):
            cmd=receive(pipe)
            if cmd['method']=='result':
                break
            response=session.send(cmd['method'],cmd.get('params',{}))
            if cmd['method'].startswith('Input.'):
                sent.append(cmd['params']['type'])
                if len(sent)==drop:
                    send(pipe,{'error':True})
                    continue
            send(pipe,{'value':response})
        row=dict(cmd,case='submit-'+str(drop),before=before,**observe(page))
        ok=(sent==['mousePressed','mouseMoved','mouseMoved','mouseReleased','mousePressed','mouseReleased'] and
            row['status']!='SUCCESS' and len(row['saved'])==(drop==6))
        log(dict(row,passed=ok,sent=sent))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class Store(App):
        def receive_form(self,body):
            self.order=json.loads(body)

        def on_save(self):
            if self.case!='no-write':
                doc=dict(self.initial,order='wrong' if self.case=='wrong' else self.order,other=self.case=='extra')
                self.commit(doc,export=self.case!='stale')

    db=Store(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    html=fixture('1.14.2',['3','1','2'],script="""
        button.onclick=()=>{
          const order=[...list.children].map(e=>e.innerText).join(',');
          fetch('/save',{method:'POST',body:JSON.stringify(order)}).then(()=>document.title='Saved')
        };
    """)
    page.context.unroute_all()
    page.route(db.page,lambda route:route.fulfill(body=html,content_type='text/html'))
    for path in ('jquery/jquery.min.js','1.14.2/jquery-ui.min.js'):
        page.route(db.origin+'/'+path,lambda route,request,p=path:route.fulfill(path=temp/p))
    for case in ['preview','ok','wrong','no-write','extra','stale','before','binding','checkpoint','final-only']:
        db.reset(case,9871,'both')
        db.initial=dict(order='3,1,2',other=False,owner=db.marker)
        db.expected=dict(db.initial,order='1,2,3')
        db.commit(db.initial)
        changes=[dict(pointer='/order',before='3,2,1' if case=='before' else '3,1,2',after='1,2,3')]
        goal='Sort numbers in ascending order and click Submit.'
        plan=dict(version=2,goal=goal,pageUrl=db.page,steps=[[],changes])
        if case=='checkpoint':
            plan['steps'][0]=[dict(pointer='/other',before=False,after=True)]
        if case=='final-only':
            plan=dict(version=1,goal=goal,pageUrl=db.page,changes=changes)
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        if case=='binding':
            plan['goal']=SORT
        page.goto(db.page)
        page.evaluate(WATCH)
        row=ask(page,pipe,goal,binding=str(db.binding),plan=encode(plan),privateMarker=db.marker,
                mode='preview' if case=='preview' else 'execute')
        db.drain()
        submit=case in ['ok','no-write','wrong','extra','stale','final-only']
        if submit:
            page.wait_for_function("document.title==='Saved'",timeout=2500)
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        verified=bool(row['receipt'].get('downstream_verified'))
        events=page.evaluate('events')
        count=2 if submit else 1 if case=='checkpoint' else 0
        ok=(not db.errors and db.requests==(['/save'] if submit else []) and
            (row['status']=='SUCCESS')==(case in ['preview','ok','final-only']) and
            verified==matched==(case in ['ok','final-only']) and sum(e['type']=='mousedown'for e in events)==count)
        log(dict(row,case=case,events=events,requests=db.requests,shown=page.title()=='Saved',
                 matched=matched,verified=verified,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0

def extract(temp,archives):
    """Run against downloaded, unmodified scripts in an empty local profile."""
    import tarfile
    versions=[
        ('jquery','jquery-3.7.1.tgz','package/dist/','68a9f787516da47c680e09c187bcbac4536b6f85d90eb882844e12919e583f53'),
        ('1.13.3','jquery-ui-dist-1.13.3.tgz','package/','8b41fb4fc5bc8ebace9a353f917bebccf307cd16f67e3d771441b03d29ef7b52'),
        ('1.14.2','jquery-ui-1.14.2.tgz','package/dist/','8f021edc451532d858f438eff47780b646df4fb36d2a7232eedb35c38bc6a244')]
    for version,file,prefix,checksum in versions:
        path=archives/file
        assert digest(path.read_bytes())==checksum
        folder=temp/version
        folder.mkdir()
        with tarfile.open(path) as tar:
            for m in tar:
                if not m.isfile() or not m.name.startswith(prefix):
                    continue
                rel=m.name[len(prefix):]
                if version=='1.14.2' and rel.startswith('themes/base/'):
                    rel=rel[len('themes/base/'):]
                if rel not in ('jquery.min.js','jquery-ui.css','jquery-ui.min.js') and not re.fullmatch(r'images/[a-zA-Z0-9_.-]+\.png',rel):
                    continue
                dest=folder/rel
                dest.parent.mkdir(exist_ok=True)
                dest.write_bytes(tar.extractfile(m).read())
        if version=='jquery':
            continue
        yield version

def libraries(temp,page,agent,log,archives):
    for version in extract(temp,archives):
        cases=[]
        for width in (1,2,3,4):
            names=list('ABCDEFGH') if width!=3 else list('ABCDEFGHI')
            for a,b in [(0,len(names)-1),(len(names)-1,0),(width-1,width),(width,width-1)]:
                goal=f'将「{names[a]}」拖到第{b+1}位。'
                want=list(range(len(names)))
                want.insert(b,want.pop(a))
                cases.append((goal,names,width,want,'none',a))
        for direction in (1,-1):
            for names in (['9','-1','-1','0','200'],['2','4','6'],['4','3','2','1']):
                want=sorted(range(len(names)),key=lambda i:direction*int(names[i]))
                goal='将数字按'+('升' if direction==1 else '降')+'序排列，点击「应用」。'
                cases.append((goal,names,1,want,'explicit',None))
        for i,(goal,names,width,want,submit,source) in enumerate(cases):
            before=open_fixture(temp,page,names,version,width=width,button='应用')
            row=dict(ask(page,agent,goal),case=i,version=version,goal=goal,before=before,
                     width=width,want=want,**observe(page))
            ok=row['status']=='SUCCESS'
            if ok:
                check_order(row,want,submit,source)
                assert row['saved']==([[names[i] for i in want]] if submit=='explicit' else [])
            log(dict(row,passed=ok))

def main():
    if not __debug__:
        raise RuntimeError('Use Python with assertions')
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--group',choices=['public','libraries','controls','faults','state','audit','catalog-audit'],required=True)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--archives',type=Path)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--seed',type=int,default=106931)
    parser.add_argument('--count',type=int,default=24)
    parser.add_argument('--ablation',action='store_true')
    args=parser.parse_args()
    if args.group in ['audit','catalog-audit']:
        records=[json.loads(l) for l in args.reference.read_bytes().splitlines()]
        result=(audit if args.group=='audit' else catalog)(records)
        with args.out.open('x',encoding='utf8',newline='\n') as out:
            print(json.dumps(result,sort_keys=True,indent=2),file=out)
        print(result)
        return
    stats=Counter()
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        file=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))

        def log(row):
            print(json.dumps(row),file=file,flush=True)
            stats[row.get('arm',args.group),row.get('passed',row['status']=='SUCCESS')]+=1
            if row.get('passed') is False:
                print(row.get('case'),row['summary'],row['events'][:6],flush=True)

        temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        page.set_viewport_size(dict(width=900,height=820))
        if args.group=='public':
            if not args.previous:
                parser.error('--previous required')
            page.set_viewport_size(dict(width=500,height=320))
            public(args,stack,page,agent,log)
        elif args.group=='libraries':
            if not args.archives:
                parser.error('--archives required')
            libraries(temp,page,agent,log,args.archives)
        elif args.archives is None:
            parser.error('--archives required')
        elif not list(extract(temp,args.archives)):
            raise ValueError('Missing libraries')
        elif args.group=='controls':
            controls(temp,page,agent,log)
        elif args.group=='faults':
            faults(temp,stack,page,args.dist,log)
        elif args.group=='state':
            state(temp,stack,page,agent,args.dist,log)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[args.group,False]:
        raise SystemExit(1)


if __name__=='__main__':
    main()

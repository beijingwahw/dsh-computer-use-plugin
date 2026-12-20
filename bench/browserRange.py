"""Offline integer control audit. Only the original instruction and pinned URL
go to the plugin. The separate page observer checks the actual event stream.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import re
import tempfile
import time

from browserCatalog import inventory
from browserPanels import host, start, receive, send, digest

TASKS=('use-slider','use-slider-2','use-spinner','form-sequence')
WATCH="""()=>{
  const all=q=>[...document.querySelectorAll(q)];
  const elements=all('.ui-slider-handle,input[type=range],input[type=number],[role=spinbutton],div[role=slider]');
  const boxes=all('input[type=checkbox]');
  const button=document.querySelector('button');
  window.observe=()=>({
    values:elements.map(e=>Number(e.value??e.ariaValueNow??e.parentElement.nextElementSibling.innerText)),
    checked:boxes.map(e=>e.checked)
  });
  window.log=[];
  for(const event of ['keydown','keyup','click','focus']){
    addEventListener(event,e=>{
      const slot=elements.indexOf(e.target);
      const box=boxes.indexOf(e.target);
      log.push([event,slot>=0?slot:box>=0?box+elements.length:e.target===button?'submit':'other',
        e.key??'',e.isTrusted,...observe().values]);
    },true);
  }
  return observe();
}"""


def command(page,goal,**overrides):
    return dict(dict(page=page.url,goal=goal,grant=True,choices=True,sequence=True,steps=20,
                     ranges=True,explore=True,mode='execute'),**overrides)


def ask(page,pipe,goal,**opts):
    start_time=time.monotonic()
    send(pipe,command(page,goal,**opts))
    reply=receive(pipe)
    assert reply['method']=='result'
    return dict(status=reply['status'],summary=reply['summary'],receipt=reply.get('receipt') or {},
                steps=reply.get('steps',0),preview=reply.get('range'),
                ms=round(1000*(time.monotonic()-start_time)))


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
                result=ask(page,pipe,goal,ranges=enabled)
                page.wait_for_timeout(70)
                events,after,done,reward=page.evaluate('[log,observe(),WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                log(dict(result,task=task,seed=seed,arm=arm,enabled=enabled,source=digest(path.read_bytes()),
                         goal=goal,frame=frame,before=before,after=after,events=events,done=done,reward=reward))
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def verify_run(r):
    """Ground truth from literal goals and independent observations, never receipt targets."""
    task=r['task']
    goal=r['goal']
    box=None
    if task=='use-slider-2':
        goals=json.loads(re.fullmatch(r'Set the sliders to the combination (\[.*\]) and submit\.',goal)[1])
        assert len(goals)==3
    else:
        if task=='form-sequence':
            m=re.fullmatch(r'Select (-?\d+) with the slider, click the (1st|2nd|3rd) checkbox, then hit Submit\.',goal)
            box=int(m[2][0])-1
        else:
            kind={'use-slider':'slider','use-spinner':'spinner'}[task]
            m=re.fullmatch(r'Select (-?\d+) with the '+kind+r' and hit Submit\.',goal)
        goals=[int(m[1])]
    n=len(goals)
    values=r['before']['values'][:]
    checked=r['before']['checked'][:]
    assert len(values)==n and checked==[False]*(0 if box is None else 3)
    assert all(type(v) is int and -1000<=v<=1000 for v in values+goals)
    expected=[]
    changes=[]
    for i,target in enumerate(goals):
        diff=target-values[i]
        if diff:
            expected.append(['focus',i,'',True,*values])
            changes.append(abs(diff))
        for _ in range(abs(diff)):
            key='ArrowUp' if diff>0 else 'ArrowDown'
            expected.append(['keydown',i,key,True,*values])
            values[i]+=1 if diff>0 else -1
            expected.append(['keyup',i,key,True,*values])
    if box is not None:
        expected.append(['focus',n+box,'',True,*goals])
        expected.append(['click',n+box,'',True,*goals])
        checked[box]=True
    expected.append(['focus','submit','',True,*goals])
    expected.append(['click','submit','',True,*goals])
    events=r['events']
    assert all(e[3] is True for e in events)
    assert type(r['done']) is bool and type(r['reward']) in (int,float)
    assert r['status'] in ('FAILED','SUCCESS')
    assert events==expected[:len(events)],(task,r['seed'],'incorrect action prefix')
    exact=r['after']==dict(values=goals,checked=checked)
    full=r['status']=='SUCCESS' and r['done'] and r['reward']==1 and exact and events==expected
    if r['status']=='SUCCESS':
        receipt=r['receipt']
        details=receipt['range']
        assert full and details['verified_at_submit'] and receipt['event']=='observed'
        assert receipt['mouse']['trusted_click'] and receipt['mouse']['stage']=='verified'
        assert details['presses']==sum(changes) and details['controls']==n
        assert details['kind']==('spinner' if task=='use-spinner' else 'slider')
        moves=details['entries']
        assert r['steps']==len(moves)==len(changes)+1+int(box is not None)
        assert [m['kind'] for m in moves]==[details['kind']]*len(changes)+(['checkbox'] if box is not None else [])+['button']
        assert [m['requested'] for m in moves if 'requested' in m]==changes
        for i,m in enumerate(moves):
            assert m['event']=='observed' and m['index']==i
            assert m['attempted']==m['verified']==m.get('requested',0)
    if not events:
        assert not r['done'] and r['before']==r['after'] and not r['receipt'] and not r['steps']
    return dict(full=int(full),exact=int(exact),presses=sum(e[0]=='keydown' for e in events),
                clicks=sum(e[0]=='click' for e in events),initial=int(not expected[:-2]),reported=int(r['status']=='SUCCESS'))


def audit(rows):
    assert len(rows)%8==0 and len(rows)>=8
    seeds={r['seed'] for r in rows}
    assert max(seeds)-min(seeds)+1==len(seeds)==len(rows)//8
    by={(r['arm'],r['task'],r['seed']):r for r in rows}
    assert len(rows)==len(by)
    totals={a:Counter() for a in ['previous','candidate']}
    results={t:Counter() for t in TASKS}
    same=0
    enabled=set()
    for t in TASKS:
        assert len({r['source'] for r in rows if r['task']==t})==1
        for n in sorted(seeds):
            a,b=[by[arm,t,n] for arm in totals]
            assert all(type(r['enabled']) is bool and all(re.fullmatch('[a-f0-9]{64}',r[k])
                       for k in ['frame','source']) for r in (a,b))
            assert b['enabled'] and all(a[k]==b[k] for k in ['source','goal','before'])
            enabled.add(a['enabled'])
            same+=a['frame']==b['frame']
            for r in [a,b]:
                metrics=verify_run(r)
                totals[r['arm']].update(metrics)
                results[t][r['arm']]+=metrics['full']
    assert len(enabled)==1
    return dict(**totals,ablation=not enabled.pop(),pairs=len(rows)//2,equal_frames=same,
                seeds=[min(seeds),max(seeds)],by_task=results)


STYLE="""<!DOCTYPE html><meta charset="utf-8"><style>
body{margin:30px}input,div,button{width:140px;height:28px;display:block;margin:12px}
input[type=checkbox]{width:15px;height:15px;display:inline-block}
</style>"""
FIELD='<input aria-label="Volume" type="range" min="-20" max="20" step="2" value="4">'
GOAL='Set the slider to 10 and click Apply.'


def fixture(field=FIELD,extra='',submit='Apply'):
    return STYLE+field+'<button>'+submit+'</button><script>'+"""
    const a=document.querySelector('input,div'),b=document.querySelector('button');
    window.saved=0; b.onclick=()=>saved++;
    """+extra+'</script>'


def controls(temp,page,agent,log):
    file=temp/'panel.html'

    def case(name,kind,field=FIELD,goal=GOAL,extra='',target=None,submit='Apply',**kw):
        file.write_text(fixture(field,extra,submit),encoding='utf8')
        page.goto(file.as_uri())
        before=page.evaluate(WATCH)
        r=ask(page,agent,goal,**kw)
        events,after,saved=page.evaluate('[log,observe(),saved]')
        downs=sum(e[0]=='keydown' for e in events)
        clicks=sum(e[0]=='click' for e in events)
        ok=(r['status']=='SUCCESS')==(kind in ('pass','preview'))
        if kind=='pass':
            ok=ok and after['values']==target and saved==1 and clicks==1 and r['receipt']['range']['verified_at_submit']
        elif kind in ('reject','preview'):
            ok=ok and not events and not saved and after==before
            if kind=='preview':
                ok=ok and r['preview']['presses']==3
        elif kind=='on-press':
            mouse=r['receipt'].get('mouse',{})
            ok=(ok and saved==0 and downs==3 and after['values']==[2] and
                mouse.get('press')=='acknowledged' and mouse.get('release')=='cleanup' and
                not any(e[:2]==['click','submit'] for e in events))
        else:
            ok=ok and bool(events) and not saved and clicks==0 and downs==int(kind=='one')
        log(dict(r,case=name,before=before,after=after,saved=saved,expected=kind,events=events,passed=bool(ok)))

    case('native-step','pass',target=[10])
    case('already','pass',goal=GOAL.replace('10','4'),target=[4])
    case('number','pass',FIELD.replace('range','number'),'将步进器调到-6，点击「应用」。',target=[-6],submit='应用')
    pair=FIELD+FIELD.replace('Volume','Gain')
    case('mixed-direction','pass',pair,'将滑块依次调到[12,-2]，点击「应用」。',target=[12,-2],submit='应用')
    case('preserve','pass',pair,'将滑块依次调到[4,2]，点击「应用」。',target=[4,2],submit='应用')
    aria='<div role="slider" aria-label="Level" tabindex="0" aria-valuenow="7"></div>'
    case('aria','pass',aria,extra="a.onkeydown=e=>{e.preventDefault();a.ariaValueNow=+a.ariaValueNow+1}",target=[10])
    case('preview','preview',mode='preview')
    for key,kw in [('grant',dict(grant=False)),('permission',dict(ranges=False)),('sequence',dict(sequence=False)),
                   ('budget',dict(steps=1)),('block-key',dict(blockedKeys='up')),('dry',dict(dry=True))]:
        case(key,'reject',**kw)
    case('block-future-key','reject',pair,'将滑块依次调到[10,0]，点击「应用」。',submit='应用',blockedKeys='arrowdown')
    for name,value in [('odd','9'),('outside','24'),('fraction','4.5'),('leading-zero','04')]:
        case(name,'reject',goal=GOAL.replace('10',value))
    for name,field in [('second',pair),('disabled',FIELD.replace('input','input disabled')),
                       ('hidden',FIELD.replace('input','input style="opacity:0"')),
                       ('wrong-role',FIELD.replace('range','number')),('label',FIELD.replace('Volume','Delete')),
                       ('name-conflict','<label for="v">Gain</label>'+FIELD.replace('input','input id="v"')),
                       ('mismatch',FIELD.replace('input','input aria-valuenow="7"')),
                       ('busy',FIELD.replace('input','input aria-busy="true"')),
                       ('extra-button',FIELD+'<button>Other</button>'),('form','<form>'+FIELD+'</form>'),
                       ('other-control',FIELD+'<input type="text">'),
                       ('too-many',FIELD.replace('max="20"','max="300"').replace('value="4"','value="250"'))]:
        case(name,'reject',field)
    case('wrong-button','reject',submit='Done')
    case('not-a-request','reject',goal=GOAL+' And do it again.')
    case('overlay','reject',extra="""a.insertAdjacentHTML('afterend',
         '<div style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;background:white"></div>')""")
    box=FIELD+'<input type=checkbox>'
    check='Select 10 with the slider, click the 1st checkbox, then hit Apply.'
    case('checked','reject',box.replace('checkbox','checkbox checked'),check)
    case('choices','reject',box,check,choices=False)
    case('handler-on-future-field','one',pair,'将滑块依次调到[10,8]，点击「Apply」。',
         'a.oninput=()=>a.nextElementSibling.onkeydown=()=>{}')
    case('loss-focus','zero',extra="a.onfocus=()=>b.focus()")
    for name,js in [('stuck','a.onkeydown=e=>e.preventDefault()'),
                    ('overshoot','a.oninput=()=>a.value=12'),
                    ('reverse','a.oninput=()=>a.value=2'),
                    ('change-focus','a.oninput=()=>b.focus()'),
                    ('renamed',"a.oninput=()=>a.ariaLabel='New'"),
                    ('changed-step',"a.oninput=()=>a.step=1"),
                    ('changed-handler',"a.oninput=()=>b.onclick=()=>saved+=2"),
                    ('replace',"a.oninput=()=>a.replaceWith(a.cloneNode(true))"),
                    ('other-field',"a.oninput=()=>a.nextElementSibling.value=10"),
                    ('obscured',"a.oninput=()=>b.disabled=true")]:
        case(name,'one',pair if name=='other-field' else FIELD,
             '将滑块依次调到[10,4]，点击「Apply」。' if name=='other-field' else GOAL,js)
    case('change-on-press','on-press',extra="document.addEventListener('mousedown',e=>{if(e.target===b)a.value=2},true)")


def faults(temp,stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    path=temp/'fault.html'
    path.write_text(fixture(),encoding='utf8')
    for drop in [None,1,2,3,4,5,6,7,8]:
        page.goto(path.as_uri())
        page.evaluate(WATCH)
        send(pipe,command(page,GOAL))
        sent=[]
        for _ in range(2000):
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
        expected=['rawKeyDown','keyUp']*3+['mousePressed','mouseReleased']
        events,saved,after=page.evaluate('[log,saved,observe()]')
        steps=8 if drop is None else (drop+1)//2*2
        ok=(sent==expected[:steps] and saved==int(drop is None or drop==8) and
            after['values']==[4+min(steps,6)] and (cmd['status']=='SUCCESS')==(drop is None))
        log(dict(case='transport',drop=drop,sent=sent,status=cmd['status'],summary=cmd['summary'],
                 receipt=cmd.get('receipt'),events=events,saved=saved,after=after,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class Store(App):
        def receive_form(self,body):
            self.number=json.loads(body)

        def on_save(self):
            if self.case!='no-write':
                doc=dict(self.initial,volume=self.number+int(self.case=='wrong'),other=self.case=='extra')
                self.commit(doc,export=self.case!='stale')

    db=Store(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    html=fixture(extra="""b.onclick=()=>{saved++;fetch('/save',{method:'POST',body:a.value})
      .then(()=>document.title='Saved')}""")
    page.context.unroute_all()
    page.route(db.page,lambda route:route.fulfill(body=html,content_type='text/html'))
    for case in ['preview','ok','wrong','no-write','extra','stale','before','binding','checkpoint','final-only']:
        db.reset(case,9871,'both')
        db.initial=dict(volume=4,other=False,owner=db.marker)
        db.expected=dict(db.initial,volume=10)
        db.commit(db.initial)
        changes=[dict(pointer='/volume',before=2 if case=='before' else 4,after=10)]
        plan=dict(version=2,goal=GOAL,pageUrl=db.page,steps=[[],changes])
        if case=='checkpoint':
            plan['steps'][0]=[dict(pointer='/other',before=False,after=True)]
        if case=='final-only':
            plan=dict(version=1,goal=GOAL,pageUrl=db.page,changes=changes)
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        if case=='binding':
            plan['goal']=GOAL.replace('10','8')
        page.goto(db.page)
        page.evaluate(WATCH)
        row=ask(page,pipe,GOAL,binding=str(db.binding),plan=encode(plan),privateMarker=db.marker,
                mode='preview' if case=='preview' else 'execute')
        db.drain()
        submit=case in ['ok','no-write','wrong','extra','stale']
        if submit:
            page.wait_for_function("document.title==='Saved'",timeout=2500)
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        verified=bool(row['receipt'].get('downstream_verified'))
        events=page.evaluate('log')
        ok=(not db.errors and db.requests==(['/save'] if submit else []) and
            (row['status']=='SUCCESS')==(case in ['preview','ok']) and
            verified==matched==(case=='ok') and bool(events)==(submit or case=='checkpoint'))
        log(dict(row,case=case,events=events,requests=db.requests,shown=page.title()=='Saved',
                 matched=matched,verified=verified,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def demo(page,agent,log):
    url=(Path(__file__).resolve().parents[1]/'docs/browser-range-demo.html').as_uri()
    for width in [375,800,1280]:
        page.set_viewport_size(dict(width=width,height=760))
        for fault in [False,True]:
            page.goto('about:blank')
            page.goto(url+('#fault' if fault else ''))
            initial=page.evaluate(WATCH)
            goal=page.locator('#request').inner_text()
            preview=ask(page,agent,goal,mode='preview')
            assert preview['status']=='SUCCESS' and not page.evaluate('log')
            row=ask(page,agent,goal)
            saved,after,events=page.evaluate('[saved,observe(),log]')
            ok=(saved==([] if fault else [[6,-2,4]]) and (row['status']=='SUCCESS')!=fault and
                after['values']==([1,-1,4] if fault else [6,-2,4]) and
                page.evaluate('document.body.scrollWidth<=innerWidth && !scrollY'))
            log(dict(row,case='demo',width=width,fault=fault,initial=initial,plan=preview['preview'],
                     events=events,saved=saved,after=after,passed=ok))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--group',choices=['public','controls','faults','state','demo','audit','catalog-audit'],required=True)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--seed',type=int,default=101171)
    parser.add_argument('--count',type=int,default=32)
    parser.add_argument('--ablation',action='store_true')
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    if not __debug__:
        raise RuntimeError('Use Python with assertions enabled')
    if args.group in ('audit','catalog-audit'):
        records=list(map(json.loads,args.reference.read_bytes().splitlines()))
        if args.group=='audit':
            result=audit(records)
        else:
            from browserFigure import catalog_audit
            result=catalog_audit(records)
            result.pop('figure_gains')
            result['range_gains']=sum(d['task'] in TASKS and d['after']=='full' for d in result['differences'])
            for row in records:
                if row.get('range'):
                    assert row['task'] in TASKS and row['arm']=='candidate'
                    if row['passed']:
                        assert row['range']['verified_at_submit']
                        assert all(e['attempted']==e['verified']==e.get('requested',0) for e in row['range']['entries'])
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
                print(row.get('case'),row['summary'],row['events'][:5],flush=True)

        temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        if args.group=='public':
            if not args.previous:
                parser.error('--previous required')
            public(args,stack,page,agent,log)
        elif args.group=='controls':
            controls(temp,page,agent,log)
        elif args.group=='faults':
            faults(temp,stack,page,args.dist,log)
        elif args.group=='state':
            state(temp,stack,page,agent,args.dist,log)
        else:
            demo(page,agent,log)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[args.group,False]:
        raise SystemExit(1)


if __name__=='__main__':
    main()

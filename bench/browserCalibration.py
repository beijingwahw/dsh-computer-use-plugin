"""Paired, cold-start, single-attempt evaluation of rendered point placement."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
import math
from pathlib import Path
from statistics import mean
import tempfile

from browserSpatial import TASKS, WATCH, digest, host, independent, inventory, point, receive, run, send, start

POINT_TASKS = TASKS[4:]


def residual(task, marks, q):
    def angle(u, v, origin):
        x = math.atan2(u[1]-origin[1], u[0]-origin[0])
        y = math.atan2(v[1]-origin[1], v[0]-origin[0])
        return abs(math.degrees(math.remainder(x-y, math.tau)))

    a = point(marks[0])
    if task == 'circle-center':
        return math.dist(q, a)
    b = point(marks[1])
    if task == 'find-midpoint':
        return math.dist(q, [(x+y)/2 for x,y in zip(a,b)])
    if task == 'right-angle':
        return abs(angle(q,a,b)-90)
    assert task == 'bisect-angle'
    c = point(marks[2])
    left, right = angle(q,b,a), angle(q,c,a)
    if left+right > angle(b,c,a)+1e-6:
        return 180
    return abs(left-right)/2


def measure(task, trace):
    before, after = trace['before'], trace['after']
    events = trace['events']
    result = dict(pointer_error=None, marker_error=None, offset=None, within=False,
                  single=False, old_pointer_rule=False)
    if not events:
        return result
    q = point(events[0])
    result['pointer_error'] = residual(task,before,q)
    if not after or len(after) <= len(before):
        return result
    marker = after[len(before)]
    end = point(marker)
    result['offset'] = [v-w for v,w in zip(end,q)]
    result['marker_error'] = residual(task,before,end)
    expected = [(name,dest) for dest in ('board','button') for name in ('mousedown','mouseup','click')]
    result['single'] = ([(e[0],e[4]) for e in events] == expected and all(e[3] for e in events)
        and all(point(e)==q for e in events[:3]) and all(point(e)==point(events[-1]) for e in events[3:]))
    # Independent of the agent's chosen aim, calibration log and success flag.
    result['within'] = bool(result['single'] and marker[0]=='circle' and after[:len(before)]==before
        and math.dist(q,end)<=3.1 and result['marker_error']<=1)
    result['old_pointer_rule'] = independent(task,'',trace)
    return result


def trial(agent,page,url,task,seed,enabled):
    page.goto(url)
    page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
    page.wait_for_function('WOB_TASK_READY===true',timeout=4000)
    goal = page.evaluate('core.getUtterance()')
    assert isinstance(goal,str) and not page.evaluate('WOB_DONE_GLOBAL')
    page.wait_for_timeout(100)
    page.evaluate(WATCH)
    frame = digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160)))
    row = run(agent,page,goal,calibrate=enabled)
    done,reward,trace = page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL,trace]')
    success = bool(done and row['status']=='SUCCESS' and reward>0)
    return dict(row,task=task,seed=seed,frame=frame,trace=trace,done=done,reward=reward,
                positive=success,passed=success and reward==1,**measure(task,trace))


def public(args,stack,agent,page,log):
    rt,_,files = inventory()
    previous = start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(previous)['ready']
    devices = [('candidate',agent),('previous',previous)]
    for task in POINT_TASKS:
        for seed in range(args.seed,args.seed+args.count):
            pair=[]
            for arm,dev in devices[::1 if seed%2 else -1]:
                rec=trial(dev,page,(rt/files[task]).as_uri(),task,seed,arm=='candidate' or not args.ablation)
                log(dict(rec,arm=arm))
                pair.append((rec['frame'],rec['instruction'],rec['trace']['before']))
            assert pair[0][1:]==pair[1][1:]
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def audit(rows):
    if not __debug__:
        raise RuntimeError('Assertions required')
    assert rows and len(rows)%2==0
    pairs={}
    for x,y in zip(rows[::2],rows[1::2]):
        if x['arm']=='previous':
            x,y=y,x
        assert (x['arm'],y['arm'])==('candidate','previous')
        k=(x['task'],x['seed'])
        assert k not in pairs and x['trace']['before']==y['trace']['before']
        assert all(x[t]==y[t] for t in ('instruction','seed','task'))
        for r in (x,y):
            check=measure(r['task'],r['trace'])
            assert all(v==r[t] for t,v in check.items())
            assert r['positive']==bool(r['done'] and r['reward']>0 and r['status']=='SUCCESS')
            assert r['passed']==(r['positive'] and r['reward']==1)
            if r['positive']:
                assert r['single'] and r['proof']['submit_verified']
                g=r['proof']['gesture']
                assert g['moves']==0 and g['geometry'] and g['pixels'] and g['events']
        pairs[k]=(x,y)
    seeds=sorted({n for _,n in pairs})
    assert set(pairs)=={(t,n) for t in POINT_TASKS for n in seeds}
    for task in POINT_TASKS:
        accepted=[]
        for seed in seeds:
            x,y=pairs[task,seed]
            c=((x.get('proof') or {}).get('gesture') or {}).get('calibration')
            if c and c['mode']=='compensated':
                assert c['support']==2 and len(accepted)>=2
                dx,dy=c['correction']['x'],c['correction']['y']
                assert math.hypot(dx,dy)<=3 and all(a['offset']==[-dx,-dy] for a in accepted[-2:])
                if x['positive'] and y['positive']:
                    a,b=point(x['trace']['events'][0]),point(y['trace']['events'][0])
                    assert [a[0]-b[0],a[1]-b[1]]==[dx,dy]
            elif x['positive'] and y['positive']:
                assert point(x['trace']['events'][0])==point(y['trace']['events'][0])
            if x['positive']:
                accepted.append(x)
            elif x['trace']['events']:
                accepted=[]
    def stats(rs):
        placed=[r for r in rs if r['marker_error'] is not None]
        return dict(n=len(rs),full=sum(r['passed'] for r in rs),positive=sum(r['positive'] for r in rs),
            reward_mean=mean(r['reward'] for r in rs),within=sum(r['positive'] and r['within'] for r in rs),
            original_rule=sum(r['positive'] and r['old_pointer_rule'] for r in rs),
            confirmed_single=sum(r['single'] for r in rs),observed_markers=len(placed),
            corrected=sum((((r.get('proof') or {}).get('gesture') or {}).get('calibration') or {}).get('mode')=='compensated' for r in rs))
    def detail(rs):
        p=[r for r in rs if r['marker_error'] is not None]
        return dict(stats(rs),unit='CSS px' if rs[0]['task'] in POINT_TASKS[:2] else 'deg',
                    marker_mean=mean(r['marker_error'] for r in p) if p else None,
                    pointer_mean=mean(r['pointer_error'] for r in p) if p else None)
    def arm(name):
        rs=[r for r in rows if r['arm']==name]
        return dict(stats(rs),by_task={t:detail([r for r in rs if r['task']==t]) for t in POINT_TASKS},
                    failures=[[r['task'],r['seed']] for r in rs if not r['positive']])
    return dict(pairs=len(pairs),identical_frames=sum(x['frame']==y['frame'] for x,y in pairs.values()),
        mismatches=[list(k) for k,(x,y) in pairs.items() if x['frame']!=y['frame']],seeds=seeds,previous=arm('previous'),candidate=arm('candidate'),
        marker_improved=sum(x['marker_error']<y['marker_error'] for x,y in pairs.values() if x['single'] and y['single']),
        marker_worse=sum(x['marker_error']>y['marker_error'] for x,y in pairs.values() if x['single'] and y['single']),
        reward_worse=sum(x['reward']<y['reward'] for x,y in pairs.values()),
        reward_improved=sum(x['reward']>y['reward'] for x,y in pairs.values()))

GOAL='Find and click on the center of the circle, then press submit.'


def drawing(file,x,dx,dy,*,scale=1,button='Submit',mode='plain'):
    file.write_text(f"""<!doctype html><meta charset="utf-8">
<style>body{{margin:30px}}svg{{background:#fffcf2;display:block}}button{{padding:16px;margin:15px}}</style>
<svg viewBox="0 0 400 240" width="{400*scale}" height="{240*scale}">
<circle cx="{x}" cy="108" r="30" fill="#315875"/></svg>
<button type="button">{button}</button>
<script>
const board=document.querySelector('svg'),button=document.querySelector('button');
const mode='{mode}';
board.addEventListener('click',e=>{{
  const p=new DOMPoint(e.clientX+({dx}),e.clientY+({dy})).matrixTransform(board.getScreenCTM().inverse());
  const mark=document.createElementNS(board.namespaceURI,'circle');
  mark.setAttribute('cx',p.x);mark.setAttribute('cy',p.y);
  mark.setAttribute('r',4);mark.setAttribute('fill','#d9f112');
  board.append(mark);
  if(mode==='wrong-color')mark.setAttribute('fill','#315875');
  if(mode==='disable')button.disabled=true;
  if(mode==='stale')board.replaceWith(board.cloneNode(true));
  if(mode==='mapping')board.setAttribute('viewBox','2 0 400 240');
  if(mode==='double')board.append(mark.cloneNode());
  if(mode==='spoof')board.dispatchEvent(new MouseEvent('mouseup',{{bubbles:true}}));
}});
button.addEventListener('click',()=>{{}});
if(mode==='last-move')button.addEventListener('mousedown',()=>board.lastElementChild.setAttribute('cx',52));
if(mode==='occlude'){{
  const layer=document.createElement('div');
  layer.style.cssText='position:fixed;background:#c40;pointer-events:none;left:'+({x}+28)+'px;top:136px;width:1px;height:1px';
  document.body.append(layer);
}}
</script>""",encoding='utf8')


def visit(page,file):
    page.goto(file.resolve().as_uri())
    page.evaluate(WATCH)


def summarized(reply,trace):
    proof=reply.get('receipt',{}).get('spatial') or {}
    g=proof.get('gesture') or {}
    c=(reply.get('gesture') or g).get('calibration') or {}
    events=trace['events']
    actions=[e[4] for e in events if e[0]=='mousedown']
    submits=sum(e[0]=='click' and e[4]=='button' for e in events)
    return dict(support=c.get('support'),mode=c.get('mode'),correction=c.get('correction'),
        preview=bool(reply.get('preview')),status=reply['status'],actions=actions,submits=submits,
        received=bool(proof.get('submit_verified')),error=g.get('error_px'),trace=trace)


def controls(temp,page,agent,log):
    def one(name,x,expected,dx=2,dy=2,*,file='board',result='ok',button='Submit',scale=1,mode='plain',**kw):
        f=temp/(file+'.html')
        drawing(f,x,dx,dy,scale=scale,button=button,mode=mode)
        visit(page,f)
        cmd=dict(page=page.url,goal=GOAL if button=='Submit' else 'Click the center of the circle then press "Apply".',
                 mode='preview' if result=='preview' else 'execute',grant=True,steps=5,spatial=True,calibrate=True,sequence=True)
        cmd.update(kw)
        send(agent,cmd)
        r=receive(agent)
        rec=summarized(r,page.evaluate('trace'))
        good=result in ('ok','preview')
        passed=((rec['status']=='SUCCESS')==good and rec['submits']==int(result=='ok') and
                rec['received']==(result=='ok') and rec['support']==expected)
        if result in ('preview','none'):
            passed=passed and not rec['trace']['events']
        elif result=='ok':
            t=rec['trace']
            m=measure('circle-center',t)
            a=point(t['before'][0])
            distance=math.dist(a,[math.floor(a[0]+.5)+(0 if expected==2 else dx),
                                  math.floor(a[1]+.5)+(0 if expected==2 else dy)])
            passed=bool(passed and m['single'] and m['offset']==[dx,dy] and abs(m['marker_error']-distance)<.001)
            if expected==2:
                passed=passed and rec['correction']=={'x':-dx,'y':-dy}
        elif result=='stop':
            passed=passed and rec['actions']==['board']
        elif result=='late-stop':
            passed=passed and rec['actions']==['board','button']
        else:
            raise ValueError(result)
        log(dict(rec,case=name,expected=expected,outcome=result,passed=bool(passed)))
    one('preview-empty',82,0,result='preview')
    one('first',82,0)
    one('repeat',82,1)
    one('near',85,1)
    one('second',194,1)
    one('preview-ready',273,2,result='preview')
    one('different-url',273,0,file='other')
    one('different-button',273,0,button='Apply')
    one('different-viewport',273,0,scale=1.5)
    one('disabled',273,None,calibrate=False)
    one('no-approval',273,2,result='none',grant=False)
    one('sequence-disabled',273,None,result='none',sequence=False)
    one('insufficient-steps',273,None,result='none',steps=1)
    one('preview-still-ready',273,2,result='preview')
    one('obstructed',273,None,result='none',mode='occlude')
    one('apply',273,2)
    one('drift-one',250,2,1,2,result='stop')
    one('reset',210,0,0,0,result='preview')
    one('negative-first',96,0,-2,-1)
    one('negative-second',297,1,-2,-1)
    one('negative-apply',174,2,-2,-1)
    one('drift-large',242,2,3,0,result='stop')
    one('reset-large',193,0,result='preview')
    one('conflict-first',95,0)
    one('conflict-second',210,1,1,0)
    one('conflict-erased',298,0,result='preview')
    for i,(a,b) in enumerate([(0,0),(-3,0),(0,2),(1,-2),(1,1),(-1,2),(2,0),(1.5,0)]):
        expected=0 if i in (0,7) else 2
        for j,x in enumerate((74,251,123,326)):
            one(f'offset-{i}-{j}',x,min(j,expected),a,b,file=f'offset{i}')
    for mode in ('wrong-color','disable','stale','mapping','double','spoof','last-move'):
        one(mode+'-learn',84,0)
        one(mode+'-confirm',187,1)
        one(mode,321,2,mode=mode,result='late-stop' if mode=='last-move' else 'stop')
        one(mode+'-clear',174,0,result='preview')


def faults(temp,stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    f=temp/'fault.html'
    def execute(name,x,expected,*,drop=None,preview=False):
        drawing(f,x,2,2)
        visit(page,f)
        send(pipe,dict(page=page.url,goal=GOAL,grant=True,spatial=True,calibrate=True,
                       sequence=True,mode='preview' if preview else 'execute'))
        sent=[]
        discarded=False
        for _ in range(900):
            cmd=receive(pipe)
            if cmd['method']=='result':
                break
            reply=session.send(cmd['method'],cmd.get('params',{}))
            if cmd['method']=='Input.dispatchMouseEvent':
                sent.append(cmd['params']['type'])
                if len(sent)==drop:
                    discarded=True
                    send(pipe,{'error':True})
                    continue
            send(pipe,{'value':reply})
        else:
            raise AssertionError('Unexpected CDP loop')
        rec=summarized(cmd,page.evaluate('trace'))
        success=drop is None
        pairs=0 if preview else 1 if drop in (1,2) else 2
        passed=(sent==['mousePressed','mouseReleased']*pairs and
                (rec['status']=='SUCCESS')==success and rec['support']==expected and
                rec['submits']==int(not preview and drop in (None,4)) and
                discarded==(drop is not None) and rec['received']==(not preview and success))
        log(dict(rec,case=name,requests=sent,discarded=discarded,passed=passed))
    for i in (1,2,3,4):
        execute(f'warm-{i}',79,0)
        execute(f'confirm-{i}',249,1)
        execute(f'dropped-{i}',161,2,drop=i)
        execute(f'empty-{i}',218,0,preview=True)
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def demo(page,agent,log):
    file=Path(__file__).resolve().parents[1]/'docs/browser-calibration-demo.html'
    for width,height in [(1080,740),(760,900),(390,844)]:
        page.set_viewport_size(dict(width=width,height=height))
        page.goto(file.as_uri())
        for i in range(3):
            if i:
                page.wait_for_function('!accepted && placed===null',timeout=5000)
            # This demo reuses the document. Each listener must write only to its own trace.
            page.evaluate(WATCH.replace('window.trace={','const trace=window.trace={'))
            cmd=dict(page=page.url,goal='点击圆心，点击「核对」。',grant=True,spatial=True,sequence=True,calibrate=True)
            send(agent,dict(cmd,mode='preview'))
            prev=receive(agent)
            c=prev.get('gesture',{}).get('calibration',{})
            preview=prev['status']=='SUCCESS' and c.get('support')==i and not page.evaluate('trace.events')
            send(agent,dict(cmd,mode='execute'))
            reply=receive(agent)
            trace,accepted,reported=page.evaluate('[trace,accepted,last]')
            rec=summarized(reply,trace)
            m=measure('circle-center',trace)
            passed=bool(preview and rec['support']==i and rec['status']=='SUCCESS' and rec['received'] and
                        accepted and m['single'] and abs(m['marker_error']-reported)<.001 and
                        m['within']==(i==2) and m['offset'] is not None and math.dist(m['offset'],[2,2])<.001)
            log(dict(rec,case=f'{width}-{i+1}',preview_clean=preview,reported=reported,
                     measured=m,passed=passed))
            if not passed:
                break


def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class PointStore(App):
        def receive_form(self,body):
            self.coords=json.loads(body)

        def on_open(self):
            doc=dict(self.initial,x=self.coords[0],y=self.coords[1])
            if self.case=='wrong-point':
                doc['x']+=1
            self.commit(doc,export=self.case!='missing-export')

        def on_save(self):
            if self.case=='no-publish':
                return
            self.commit(dict(self.expected,published=True,extra=self.case=='collateral'))

    db=PointStore(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    page.context.unroute_all()
    f=temp/'persist.html'
    page.route(db.page,lambda route:route.fulfill(body=f.read_text('utf8'),content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none'"}))

    def check(name,x,support,case='ok',preview=False):
        db.reset(case,42117,'both')
        drawing(f,x,2,2)
        html=f.read_text('utf8').replace('  board.append(mark);','  board.append(mark);persist("/open");')
        html=html.replace("button.addEventListener('click',()=>{});","""
const persist=path=>{
  const m=board.lastElementChild;
  fetch(path,{method:'POST',body:JSON.stringify([m.cx.baseVal.value,m.cy.baseVal.value])});
};
button.addEventListener('click',()=>persist('/save'));
""")
        f.write_text(html,encoding='utf8')
        dx=0 if support==2 else 2
        db.initial=dict(x=0,y=0,published=False,extra=False,audit=db.marker)
        db.expected=dict(db.initial,x=x+dx,y=108+dx,published=True)
        db.commit(db.initial)
        plan=dict(version=2,goal=GOAL,pageUrl=db.page,
                  steps=[[dict(pointer='/x',before=0,after=x+dx),dict(pointer='/y',before=0,after=108+dx)],
                         [dict(pointer='/published',before=False,after=True)]])
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        page.goto(db.page)
        page.evaluate(WATCH)
        send(pipe,dict(page=page.url,goal=GOAL,grant=True,spatial=True,calibrate=True,sequence=True,
                       mode='preview' if preview else 'execute',plan=encode(plan),binding=str(db.binding),
                       privateMarker=db.marker))
        reply=receive(pipe)
        db.drain()
        rec=summarized(reply,page.evaluate('trace'))
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        downstream=bool(reply.get('receipt',{}).get('downstream_verified'))
        writes=[] if preview else ['/open'] if case in ('wrong-point','missing-export') else ['/open','/save']
        good=case=='ok'
        passed=(rec['support']==support and (rec['status']=='SUCCESS')==good and not db.errors and
                db.requests==writes and rec['submits']==int('/save' in writes) and
                matched==downstream==(good and not preview) and (not preview or not rec['trace']['events']))
        log(dict(rec,case=name,requests=db.requests,matched=matched,downstream=downstream,passed=passed))
    for k in ['wrong-point','missing-export','no-publish','collateral']:
        check(k+'-warm',90,0)
        check(k+'-confirm',199,1)
        check(k+'-aligned',271,2)
        check(k,144,2,k)
        check(k+'-reset',260,0,preview=True)
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--group',choices=['public','controls','demo','faults','state','audit'],required=True)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--ablation',action='store_true')
    parser.add_argument('--seed',type=int,default=92211)
    parser.add_argument('--count',type=int,default=16)
    args=parser.parse_args()
    if not __debug__:
        raise RuntimeError('Enable Python assertions')
    if args.group=='audit':
        if not args.reference:
            parser.error('Provide --reference public.jsonl')
        summary=audit(list(map(json.loads,args.reference.read_bytes().splitlines())))
        with args.out.open('x',encoding='utf8',newline='\n') as out:
            print(json.dumps(summary,indent=2),file=out)
        return
    if args.group=='public' and not args.previous:
        parser.error('Public runs require --previous')
    stats=Counter()
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        out=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))
        def log(r):
            print(json.dumps(r,ensure_ascii=False,separators=(',',':')),file=out,flush=True)
            stats[r.get('arm',args.group),r.get('positive',r['passed'])]+=1
        if args.group=='public':
            public(args,stack,agent,page,log)
        else:
            temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
            page.set_viewport_size(dict(width=1080,height=740))
            if args.group=='controls':
                controls(temp,page,agent,log)
            elif args.group=='state':
                state(temp,stack,page,agent,args.dist,log)
            elif args.group=='faults':
                faults(temp,stack,page,args.dist,log)
            else:
                demo(page,agent,log)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[args.group,False]:
        raise SystemExit(1)


if __name__=='__main__':
    main()

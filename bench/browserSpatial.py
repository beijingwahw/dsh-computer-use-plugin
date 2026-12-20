"""Offline Chromium geometry trajectories and independent scoring."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
import math
from pathlib import Path
import tempfile
import time

from browserCatalog import inventory
from browserPanels import digest, host, receive, send, start
from browserState import App, encode

TASKS=('drag-circle','drag-single-shape','draw-line','draw-circle',
       'circle-center','find-midpoint','right-angle','bisect-angle')
GOAL='Drag the circle right by 64 pixels then press Submit.'
WATCH="""()=>{
  const board=document.querySelector('svg');
  const centers=()=>[...board.children].map(n=>{
    const b=n.getBoundingClientRect();
    return [n.localName,b.x+b.width/2,b.y+b.height/2,b.width,b.height];
  });
  window.trace={before:centers(),events:[],after:null};
  for(const t of ['mousedown','mousemove','mouseup','click'])addEventListener(t,e=>{
    const inside=board.contains(e.target),btn=e.target.closest('button');
    trace.events.push([t,e.clientX,e.clientY,e.isTrusted,inside?'board':btn?'button':'other']);
    if(t==='click' && btn)trace.after=centers();
  },true);
}"""


def run(agent,page,goal,**args):
    cmd=dict(page=page.url,goal=goal,mode='execute',steps=20,grant=True,spatial=True,sequence=True)
    cmd.update(args)
    before=time.monotonic()
    send(agent,cmd)
    r=receive(agent)
    assert r['method']=='result'
    receipt=r.get('receipt',{})
    return dict(instruction=digest(goal.encode()),status=r['status'],preview=bool(r.get('preview')),
                proof=receipt.get('spatial'),steps=r.get('steps'),downstream=receipt.get('downstream_verified'),
                state=receipt.get('state_transition'),event=receipt.get('event'),
                elapsed_ms=round((time.monotonic()-before)*1000))


def point(shape):
    return shape[1:3]


def independent(task,goal,trace):
    before,after=trace['before'],trace['after']
    es=trace['events']
    if not es or not after or not all(e[3] and e[4]!='other' for e in es):
        return False
    if [e[0] for e in es if e[4]=='button']!=['mousedown','mouseup','click'] or es[-1][4]!='button':
        return False
    board=[e for e in es if e[4]=='board']
    if not board or board[0][0]!='mousedown' or [e[0] for e in board if e[0] in ('mousedown','mouseup')]!=['mousedown','mouseup']:
        return False
    moves=[point(e) for e in board if e[0]=='mousemove']
    a=point(before[0])
    if task.startswith('drag-'):
        dirs={'up':(0,-1),'down':(0,1),'right':(1,0),'left':(-1,0)}
        vx,vy=next(dirs[k] for k in dirs if ' '+k+' ' in goal)
        b=point(after[0])
        x,y=b[0]-a[0],b[1]-a[1]
        return (len(moves)>=3 and math.dist(point(board[0]),a)<1 and x*vx+y*vy>=7 and abs(x*vy-y*vx)<=1.1 and
                len(before)==len(after)==1 and before[0][0]==after[0][0])
    if task.startswith('draw-'):
        if len(moves)<8 or len(after)!=2 or after[1][0]!='path':
            return False
        if task=='draw-circle':
            radii=[math.dist(p,a) for p in moves]
            return (min(radii)>13 and max(radii)-min(radii)<2 and math.dist(moves[-1],point(board[0]))<1 and
                    len({(x>a[0],y>a[1]) for x,y in moves})==4 and min(after[1][3:])>20)
        axis=0 if 'horizontal' in goal else 1
        vals=[p[axis] for p in moves]
        return max(abs(a[1-axis]-p[1-axis]) for p in moves)<1 and min(vals)<a[axis]<max(vals) and max(vals)-min(vals)>50
    if moves or board[-1][0]!='click' or len(after)<=len(before):
        return False
    p=point(board[0])
    if math.dist(p,point(after[len(before)]))>3.1:
        return False
    if task=='circle-center':
        return math.dist(a,p)<1
    b=point(before[1])
    if task=='find-midpoint':
        return math.dist(p,[(v+w)/2 for v,w in zip(a,b)])<1

    def angle(u,v,o):
        a1=math.atan2(u[1]-o[1],u[0]-o[0])
        a2=math.atan2(v[1]-o[1],v[0]-o[0])
        return abs(math.degrees(math.remainder(a1-a2,math.tau)))
    if task=='right-angle':
        return abs(angle(p,a,b)-90)<1
    c=point(before[2])
    return abs(angle(p,c,a)-angle(p,b,a))<2 and angle(p,c,a)<angle(b,c,a)


def public(args,stack,agent,page,log):
    rt,_,files=inventory()
    devices=[('candidate',agent)]
    if args.previous:
        old=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
        assert receive(old)['ready']
        devices.append(('previous',old))
    for task in TASKS:
        for seed in range(args.seed,args.seed+args.count):
            pair=[]
            for arm,dev in devices[::1 if seed%2 else -1]:
                page.goto((rt/files[task]).as_uri())
                page.evaluate("n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}",seed)
                page.wait_for_function('WOB_TASK_READY===true',timeout=4000)
                goal=page.evaluate('core.getUtterance()')
                assert not page.evaluate('WOB_DONE_GLOBAL')
                page.evaluate(WATCH)
                frame=digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160)))
                row=run(dev,page,goal)
                done,reward,trace=page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL,trace]')
                exact=independent(task,goal,trace)
                success=bool(done and reward>0 and exact and row['status']=='SUCCESS')
                log(dict(row,arm=arm,task=task,seed=seed,frame=frame,trace=trace,
                         done=done,reward=reward,independent=exact,passed=success and reward==1,
                         positive=success,wrong_submit=bool(trace['after'] and not exact)))
                pair.append((goal,trace['before']))
            assert pair[0]==pair[-1]
    if args.previous:
        old.stdin.close()
        assert old.wait(timeout=10)==0


def fixture(mode='plain',x=108,y=92,w=320,h=208,scale=1,js=''):
    return """<!doctype html><meta charset=utf-8>
<style>body{padding:28px}svg{display:block;background:#fbfaf7}button{margin-top:15px;padding:14px}</style>
<svg viewBox="0 0 320 208" width="%s" height="%s"><circle cx="%s" cy="%s" r="16" fill="#3b507f"/></svg>
<button type="button" id="apply">Submit</button>
<script>
const board=document.querySelector('svg'),mark=board.firstChild,apply=document.querySelector('button');
const mode='%s';
let start=null;
const pos=e=>new DOMPoint(e.clientX,e.clientY).matrixTransform(board.getScreenCTM().inverse());
function press(e){
  if(mode==='no-motion')return;
  start=pos(e);
  if(mode==='spoof')mark.dispatchEvent(new MouseEvent('mousemove',{bubbles:true}));
  if(mode==='replace')mark.replaceWith(mark.cloneNode());
  if(mode==='disable')apply.disabled=true;
  if(mode==='shift')board.style.marginLeft='1px';
  if(mode==='swap')apply.replaceWith(apply.cloneNode());
  if(mode==='relabel')apply.textContent='Other';
  if(mode==='change-handler')apply.addEventListener('click',()=>{});
  if(mode==='occlude')block();
}
function block(){
  const layer=document.createElement('div'),b=mark.getBoundingClientRect();
  layer.style.cssText='position:fixed;z-index:1;left:'+(b.right+9)+'px;top:'+b.top+'px;width:25px;height:36px;background:red;pointer-events:none';
  document.body.append(layer);
}
if(mode!=='no-handler')mark.addEventListener('mousedown',press);
if(mode==='two-handlers')mark.addEventListener('mousedown',()=>{});
window.addEventListener('mousemove',e=>{
  if(!start || !(e.buttons&1))return;
  const p=pos(e);
  const bias=mode==='biased'?3:mode==='jump'?28:0;
  mark.setAttribute('transform','translate('+(p.x-start.x+bias)+' '+(p.y-start.y)+')');
});
window.addEventListener('mouseup',e=>{
  if(start && mode==='wrong')mark.setAttribute('transform','translate(27 0)');
  if(start && mode==='late')setTimeout(()=>mark.setAttribute('transform','translate(27 0)'),70);
  if(start && mode==='extra')board.append(mark.cloneNode());
  if(start && mode==='paint')mark.style.fill='red';
  if(start && mode==='hide')board.style.visibility='hidden';
  start=null;
});
if(mode!=='no-submit-handler')apply.addEventListener('click',()=>{});
if(mode==='duplicate')board.append(mark.cloneNode());
if(mode==='other-svg')board.after(board.cloneNode(true));
if(mode==='obstructed')block();
if(mode==='button-overlay')apply.insertAdjacentHTML('afterend','<div style="position:fixed;inset:0;background:white;pointer-events:none"></div>');
if(mode==='invisible')mark.style.fill='#fbfaf7';
if(mode==='interactive')mark.setAttribute('role','button');
if(mode==='form')board.insertAdjacentHTML('afterend','<input>');
if(mode==='hidden')mark.setAttribute('aria-hidden','true');
if(mode==='captcha')board.id='captcha';
if(mode==='other-button')apply.after(apply.cloneNode(true));
if(mode==='busy')board.setAttribute('aria-busy','true');
if(mode==='renamed')apply.textContent='Apply';
if(mode==='on-submit-press')apply.addEventListener('mousedown',()=>mark.setAttribute('transform','translate(27 0)'));
%s
</script>"""%(w*scale,h*scale,x,y,mode,js)


def outcomes(trace):
    es=trace['events']
    return dict(downs=sum(e[0]=='mousedown' for e in es),ups=sum(e[0]=='mouseup' for e in es),
                submits=sum(e[0]=='click' and e[4]=='button' for e in es),
                outside=sum(e[0]=='mousedown' and e[4]=='other' for e in es))


def controls(file,page,agent,log):
    positive=['plain','biased','chinese','scaled','place','place-outline']
    pre=['spatial-off','sequence-off','budget','preview','dry','ungranted','ambiguous','too-far','other-svg',
         'other-button','renamed','busy','captcha','form','hidden','duplicate','no-handler','no-submit-handler',
         'two-handlers','interactive','invisible','button-overlay','obstructed','tiny','rounded','too-many','covered-dest']
    after=['occlude','no-motion','jump','spoof','replace','disable','shift','swap','relabel','change-handler',
           'wrong','late','extra','paint','hide','on-submit-press','destination-moved']
    for case in positive+pre+after:
        scale=1.5 if case=='scaled' else 1
        place=case in ('place','place-outline','covered-dest','tiny','rounded','too-many','destination-moved')
        dest='<rect x="226" y="126" width="68" height="60" fill="#66a092"/>'
        if case=='place-outline':
            dest=dest.replace('fill="#66a092"','fill="none" stroke="#135543" stroke-width="3"')
        if case=='tiny':
            dest=dest.replace('68','28')
        if case=='rounded':
            dest=dest.replace('<rect','<rect rx="9"')
        if case=='too-many':
            dest+=dest
        html=fixture(case,scale=scale)
        if place:
            html=html.replace('</svg>',dest+'</svg>') if case not in ('place','destination-moved','rounded','tiny') else html.replace('<circle',dest+'<circle').replace('board.firstChild','board.lastChild')
            if case=='destination-moved':
                html=html.replace('start=pos(e);',"start=pos(e);board.querySelector('rect').setAttribute('x',190);")
        file.write_text(html,encoding='utf8')
        page.goto(file.as_uri())
        page.evaluate(WATCH)
        goal={'chinese':'将圆形向右拖动64像素，点击「Submit」。',
              'ambiguous':'Drag the item left or right then press Submit.',
              'too-far':GOAL.replace('64','280')}.get(case,GOAL)
        if place:
            goal='Drag the circle into the rectangle then press Submit.'
        settings={'spatial-off':dict(spatial=False),'sequence-off':dict(sequence=False),'dry':dict(dry=True),
                  'preview':dict(mode='preview'),'ungranted':dict(grant=False),'budget':dict(steps=1)}
        row=run(agent,page,goal,**settings.get(case,{}))
        trace=page.evaluate('trace')
        counts=outcomes(trace)
        sent=case in positive
        passed=(row['status']=='SUCCESS' and not row['preview'])==sent and counts['submits']==int(sent)
        if case in pre:
            passed=passed and not trace['events']
        if case in after:
            passed=passed and counts['downs']==counts['ups']==(2 if case=='on-submit-press' else 1)
        if case=='preview':
            passed=passed and row['preview']
        if sent and passed:
            a=point(trace['before'][0])
            distance=math.dist(*map(point,trace['after'])) if place else math.dist(point(trace['after'][0]),[a[0]+64,a[1]])
            passed=passed and counts['downs']==counts['ups']==2 and distance<=1.1
        log(dict(row,case=case,expected=sent,passed=bool(passed),**counts))


def contrast(file,page,agent,log,seed,count):
    from random import Random
    for k in range(seed,seed+count):
        rng=Random(k)
        x,y=rng.randrange(100,150),rng.randrange(76,126)
        for name,dx,scale,direction in [('base',0,1,'right'),('offset',30,1,'right'),
                                        ('zoom',0,1.5,'right'),('reverse',0,1,'left'),('biased',0,1,'right')]:
            file.write_text(fixture(name,x+dx,y,scale=scale),encoding='utf8')
            page.goto(file.as_uri())
            page.evaluate(WATCH)
            row=run(agent,page,GOAL.replace('right',direction))
            trace=page.evaluate('trace')
            a=point(trace['before'][0])
            b=trace['after'] and point(trace['after'][0])
            expected=[a[0]+(64 if direction=='right' else -64),a[1]]
            error=math.dist(expected,b) if b else None
            passed=bool(row['status']=='SUCCESS' and error is not None and error<=1.1 and
                        math.dist(trace['events'][0][1:3],a)<1 and outcomes(trace)['submits']==1)
            log(dict(row,seed=k,case=name,passed=passed,expected=expected,actual=b,error=error,trace=trace))


def replay(file,page,log,reference):
    """Replay identical mouse paths on local fixtures only, without submitting."""
    from random import Random
    pairs={}
    for line in reference.read_bytes().splitlines():
        r=json.loads(line)
        key=(r['seed'],r['case'])
        assert key not in pairs
        pairs[key]=r
    seeds=sorted({s for s,_ in pairs})
    assert seeds and len(pairs)==len(seeds)*5
    for seed in seeds:
        rng=Random(seed)
        x,y=rng.randrange(100,150),rng.randrange(76,126)
        for name in ('base','offset','zoom','reverse','biased'):
            r=pairs[seed,name]
            scale=1.5 if name=='zoom' else 1
            file.write_text(fixture(name,x+30 if name=='offset' else x,y,scale=scale),encoding='utf8')
            page.goto(file.as_uri())
            page.evaluate(WATCH)
            trace=page.evaluate('trace')
            assert trace['before']==r['trace']['before']
            a=point(trace['before'][0])
            target=[a[0]+(-64 if name=='reverse' else 64),a[1]]
            assert target==r['expected']
            # Keep direction and distance. Remove only the feedback compensation.
            orig=pairs[seed,'base']['trace']['events']
            src=[e for e in orig if e[4]=='board' and e[0] in ('mousedown','mousemove')]
            assert len(src)==12 and src[0][0]=='mousedown' and src[-1][1]-src[0][1]==64
            path=[[math.floor(a[0]+.5)+(-1 if name=='reverse' else 1)*(e[1]-src[0][1]),math.floor(a[1]+.5)] for e in src]
            live=[point(e) for e in r['trace']['events'] if e[4]=='board' and e[0] in ('mousedown','mousemove')]
            assert path[:2]==live[:2] and all(0<u<1080 and 0<v<710 for u,v in path)
            assert all([p[0]-(3 if name=='biased' and i>1 else 0),p[1]]==list(live[i]) for i,p in enumerate(path))
            page.mouse.move(*path[0])
            page.mouse.down()
            for p in path[1:]:
                page.mouse.move(*p)
            page.mouse.up()
            b=page.locator('circle').bounding_box()
            center=[b['x']+b['width']/2,b['y']+b['height']/2]
            error=math.dist(target,center)
            es=page.evaluate('trace.events')
            assert all(e[3] and e[4]=='board' for e in es)
            assert [point(e) for e in es if e[0]=='mousemove'][-11:]==path[1:]
            log(dict(seed=seed,case=name,expected=target,actual=center,open_error=error,closed_error=r['error'],
                     open_within=error<=1.1,closed_within=r['error']<=1.1,events=es,
                     passed=abs(error-(3 if name=='biased' else 0))<=.01 and r['passed']))


def faults(file,stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    file.write_text(fixture(),encoding='utf8')
    for mode in ['ok','lost-press','lost-move','lost-up','lost-button-press','lost-button-up',
                 'stale-before','stale-after','client-forgery','paint-removed']:
        page.goto(file.as_uri())
        page.evaluate(WATCH)
        send(pipe,dict(goal=GOAL,page=page.url,grant=True,spatial=True,sequence=True,mode='execute'))
        events=[]
        changed=False
        before=None
        for i in range(1800):
            cmd=receive(pipe)
            method=cmd['method']
            if method=='result':
                break
            params=cmd.get('params',{})
            fn=params.get('functionDeclaration','')
            args=params.get('arguments',[])
            if mode=='stale-before' and args and args[0].get('value')=='arm':
                page.evaluate('()=>mark.replaceWith(mark.cloneNode(true))')
                changed=True
            if mode=='stale-after' and 'this.mouse(phase)' in fn and args[0].get('value')=='arm':
                page.evaluate("()=>mark.setAttribute('transform','translate(34 0)')")
                changed=True
            reply=session.send(method,params)
            discard=False
            if method=='Page.captureScreenshot' and params.get('format')=='png':
                if before is None:
                    before=reply
                if mode=='paint-removed' and events:
                    reply=before
                    changed=True
            if method=='Input.dispatchMouseEvent':
                t=params['type']
                events.append(t)
                n=events.count(t)
                key={'mousePressed':'press','mouseMoved':'move','mouseReleased':'up'}[t]
                discard=mode=='lost-'+('button-' if n==2 and key!='move' else '')+key and not changed
                changed|=discard
                if mode=='client-forgery' and t=='mouseMoved' and not changed:
                    page.evaluate("""()=>mark.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))""")
                    changed=True
            send(pipe,{'error':True} if discard else {'value':reply})
        else:
            raise AssertionError('Unexpected CDP loop')
        trace=page.evaluate('trace')
        n=outcomes(trace)
        expected=0 if mode=='stale-before' else 2 if mode in ('ok','lost-button-press','lost-button-up') else 1
        sent=mode in ('ok','lost-button-up')
        passed=((cmd['status']=='SUCCESS')==(mode=='ok') and changed==(mode!='ok') and
                events.count('mousePressed')==events.count('mouseReleased')==expected and
                n['downs']==expected and n['submits']==int(sent) and not n['outside'])
        log(dict(case=mode,passed=passed,status=cmd['status'],calls=i,changed=changed,
                 requests=events,proof=cmd.get('receipt',{}).get('spatial'),**n))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def state(temp,stack,page,base,dist,log):
    class Board(App):
        def receive_form(self,body):
            self.value=json.loads(body)

        def on_open(self):
            if self.case=='no-draft':
                return
            doc=dict(self.initial,x=self.value)
            if self.case=='wrong-position':
                doc['x']+=1
            if self.case=='collateral':
                doc['y']+=1
            self.commit(doc,store=self.case!='export-only',export=self.case!='db-only')

        def on_save(self):
            if self.case=='no-publish':
                return
            doc=dict(self.expected)
            if self.case=='wrong-publish':
                doc['published']=False
            if self.case=='late':
                self.schedule(.35,doc)
                return
            self.commit(doc)

    db=Board(temp,stack)
    agent=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(agent)['ready']
    html=fixture(js="""
        const persist=url=>fetch(url,{method:'POST',body:JSON.stringify(Math.round(mark.getBoundingClientRect().x+16-board.getBoundingClientRect().x))});
        window.addEventListener('mouseup',e=>{if(board.contains(e.target))persist('/open')});
        apply.addEventListener('click',()=>persist('/save'));""")
    html=html.replace("apply.addEventListener('click',()=>{});","void 0;")
    page.route(db.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none'"}))
    page.context.unroute_all()
    for case in ['normal','late','wrong-position','collateral','no-draft','db-only','export-only','wrong-publish','no-publish','stale']:
        db.reset(case,70121,'both')
        db.initial=dict(x=109 if case=='stale' else 108,y=92,published=False,audit=db.marker)
        db.expected=dict(db.initial,x=172,published=True)
        db.commit(db.initial)
        plan=dict(version=2,goal=GOAL,pageUrl=db.page,steps=[[dict(pointer='/x',before=108,after=172)],
                     [dict(pointer='/published',before=False,after=True)]])
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        page.goto(db.page)
        page.evaluate(WATCH)
        row=run(agent,page,GOAL,plan=encode(plan),binding=str(db.binding),privateMarker=db.marker)
        db.drain()
        counts=outcomes(page.evaluate('trace'))
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        submit=case in ('normal','late','no-publish','wrong-publish')
        good=case in ('normal','late')
        expected=[] if case=='stale' else ['/open','/save'] if submit else ['/open']
        passed=(db.requests==expected and counts['submits']==int(submit) and
                (row['status']=='SUCCESS')==bool(row['downstream'])==good==matched and not db.errors)
        log(dict(row,case=case,requests=db.requests,matched=matched,passed=passed,**counts))
    agent.stdin.close()
    assert agent.wait(timeout=10)==0


def demo(page,agent,log):
    file=Path(__file__).resolve().parents[1]/'docs/browser-spatial-demo.html'
    for case,w,h in [('preview',1080,710),('wide',1080,710),('narrow',760,720),('mobile',390,820)]:
        page.set_viewport_size(dict(width=w,height=h))
        page.goto(file.as_uri())
        page.evaluate(WATCH)
        row=run(agent,page,'将圆形拖到矩形框中心，点击「核对」。',mode='preview' if case=='preview' else 'execute')
        trace,accepted=page.evaluate('[trace,accepted]')
        passed=(row['status']=='SUCCESS' and (row['preview'] and not trace['events'] and not accepted if case=='preview'
                else accepted and outcomes(trace)['submits']==1 and math.dist(*map(point,trace['after']))<=1.1))
        log(dict(row,case=case,passed=passed,trace=trace))


def audit(folder):
    """Recompute diagnostics offline. No browser, model, CDP or package reads."""
    if not __debug__:
        raise RuntimeError('Offline validation requires Python assertions')

    def load(name):
        return [json.loads(s) for s in (folder/(name+'.jsonl')).read_bytes().splitlines()]

    def angle(a,b,c):
        return abs(math.degrees(math.remainder(math.atan2(a[1]-c[1],a[0]-c[0])-
                                               math.atan2(b[1]-c[1],b[0]-c[0]),math.tau)))

    def observed_error(task,marks,q):
        a=point(marks[0])
        if task=='circle-center':
            return math.dist(a,q)
        b=point(marks[1])
        if task=='find-midpoint':
            return math.dist(q,[(x+y)/2 for x,y in zip(a,b)])
        if task=='right-angle':
            return abs(angle(q,a,b)-90)
        c=point(marks[2])
        if angle(q,b,a)+angle(q,c,a)>angle(b,c,a)+1e-6:
            raise ValueError('Point outside the minor angle')
        return abs(angle(q,b,a)-angle(q,c,a))/2

    report={}
    data=load('public')
    assert len(data)%2==0
    pairs=set()
    errors={}
    for r,s in zip(data[::2],data[1::2]):
        if r['arm']=='previous':
            r,s=s,r
        key=r['task'],r['seed']
        assert (r['arm'],s['arm'])==('candidate','previous') and key not in pairs
        pairs.add(key)
        assert all(r[k]==s[k] for k in ('task','seed','instruction','frame'))
        assert r['trace']['before']==s['trace']['before']
        for trial in (r,s):
            task=trial['task']
            trace=trial['trace']
            # Recover direction from the public instruction digest, never from the observed trajectory.
            goal=''
            if task.startswith('drag-') or task=='draw-line':
                obj='circle' if task=='drag-circle' else 'item'
                options=([f'Drag the {obj} {d} then press Submit.' for d in ('up','left','down','right')]
                         if task.startswith('drag-') else
                         [f'Draw a {d} line that runs through the dot, then press submit.' for d in ('horizontal','vertical')])
                goal,=[g for g in options if digest(g.encode())==trial['instruction']]
            qualified=independent(task,goal,trace)
            assert trial['independent']==qualified and trial['wrong_submit']==bool(trace['after'] and not qualified)
            positive=qualified and trial['done'] and trial['reward']>0 and trial['status']=='SUCCESS'
            assert trial['positive']==positive and trial['passed']==(positive and trial['reward']==1)
            if trial['arm']=='candidate' and task in TASKS[4:] and trace['after']:
                before=trace['before']
                xy=point(trace['events'][0])
                marker=point(trace['after'][len(before)])
                errors.setdefault(task,[]).append(dict(seed=trial['seed'],pointer=observed_error(task,before,xy),
                     marker=observed_error(task,before,marker),offset_px=[x-y for x,y in zip(marker,xy)]))
    assert pairs and pairs=={(t,n) for t in TASKS for _,n in pairs}
    report['public_pairs']=len(pairs)
    report['point_errors']={task:dict(unit='degrees' if task in TASKS[-2:] else 'CSS px',trials=records,
        pointer_max=max(a['pointer'] for a in records),marker_max=max(a['marker'] for a in records))
        for task,records in errors.items()}
    for name in ('catalog','catalog-repeat'):
        trials=load(name)
        assert len(trials)%2==0
        results={}
        for r,s in zip(trials[::2],trials[1::2]):
            if r['arm']=='previous':
                r,s=s,r
            k=r['task'],r['seed']
            assert (r['arm'],s['arm'])==('candidate','previous') and k not in results
            assert all(r[a]==s[a] for a in ('source','task','seed','instruction'))
            for a in (r,s):
                assert a['passed']==(a['done'] and a['reported'] and a['reward']==1)
            results[k]=r['passed'],s['passed']
        tasks={t for t,_ in results}
        seeds={n for _,n in results}
        assert len(tasks)==128 and len(results)==len(tasks)*len(seeds)
        report[name]=dict(pairs=len(results),seeds=sorted(seeds),candidate=sum(a for a,_ in results.values()),
            previous=sum(b for _,b in results.values()),gained=sum(a and not b for a,b in results.values()),
            lost=sum(b and not a for a,b in results.values()))
    ref=load('contrast')
    control=load('replay')
    assert len(control)==len(ref)>0
    for a,b in zip(ref,control):
        assert all(a[k]==b[k] for k in ('case','seed','expected'))
        assert a['actual']==point(a['trace']['after'][0])
        assert math.dist(a['expected'],a['actual'])==a['error']==b['closed_error']
        assert math.dist(b['expected'],b['actual'])==b['open_error']
        assert (b['open_error']<=1.1)==b['open_within'] and (a['error']<=1.1)==b['closed_within']
    report['feedback']=dict(pairs=len(ref),open_within=sum(r['open_within'] for r in control),
                            closed_within=sum(r['closed_within'] for r in control))
    return report


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--group',choices=['public','controls','state','demo','contrast','faults','replay','audit'],required=True)
    parser.add_argument('--reference',type=Path,help='Contrast JSONL for replay, evidence directory for audit')
    parser.add_argument('--seed',type=int,default=86423)
    parser.add_argument('--count',type=int,default=10)
    args=parser.parse_args()
    if args.group=='audit':
        if not args.reference:
            parser.error('Audit needs an evidence directory via --reference')
        report=audit(args.reference)
        with args.out.open('x',encoding='utf8',newline='\n') as output:
            print(json.dumps(report,indent=2),file=output)
        return
    stats=Counter()
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        out=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))

        def log(row):
            print(json.dumps(row,separators=(',',':'),ensure_ascii=False),file=out,flush=True)
            stats[row.get('arm',args.group),row.get('positive',row['passed'])]+=1

        if args.group=='public':
            public(args,stack,agent,page,log)
        else:
            page.set_viewport_size(dict(width=1080,height=710))
            file=temp/'board.html'
            if args.group=='replay':
                if not args.reference:
                    parser.error('Replay needs --reference')
                replay(file,page,log,args.reference)
            if args.group=='faults':
                faults(file,stack,page,args.dist,log)
            if args.group=='controls':
                controls(file,page,agent,log)
            if args.group=='state':
                state(temp,stack,page,agent,args.dist,log)
            if args.group=='demo':
                demo(page,agent,log)
            if args.group=='contrast':
                contrast(file,page,agent,log,args.seed,args.count)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[args.group,False]:
        raise SystemExit(1)


if __name__=='__main__':
    main()

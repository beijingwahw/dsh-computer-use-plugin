"""Independent event checks on MiniWoB++, contrastive diagrams and transport faults."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import tempfile
from browserCatalog import inventory
from browserPanels import host, start, receive, send, digest

TASKS = {'click-color':'swatch', 'click-shape':'pick', 'count-shape':'count',
         'count-sides':'sides', 'identify-shape':'identify'}

WATCH = """()=>{
  window.audit=[];
  for(const t of ['pointerdown','mousedown','pointerup','mouseup','click'])
    window.addEventListener(t,e=>audit.push([e.type,e.clientX,e.clientY,e.isTrusted,e.target.localName,
      e.target.localName==='button'?e.target.innerText.trim():null]),true);
}"""


def record(reply, page):
    receipt = reply.get('receipt') or {}
    return dict(status=reply['status'],summary=reply['summary'],receipt=receipt,
                preview=reply.get('preview'),figure=reply.get('figure') or receipt.get('figure'),
                events=page.evaluate('audit'))


def trusted(row):
    rec = row['receipt']
    proof = rec.get('mouse') or {}
    p = rec.get('point') or {}
    events = row['events']
    return (rec.get('event')=='observed' and rec.get('input_mode')=='native' and
            proof.get('trusted_click') and proof.get('stage')=='verified' and proof.get('press')=='acknowledged' and
            proof.get('release')=='normal' and proof.get('release_acknowledged') and len(events)==5 and
            [e[0] for e in events]==['pointerdown','mousedown','pointerup','mouseup','click'] and
            all(e[1:4]==[p['x'],p['y'],True] and e[4:]==events[0][4:] for e in events))


def ask(agent, page, goal, **options):
    cmd = dict(page=page.url,goal=goal,grant=True,figures=True,answers=True,explore=True)
    cmd.update(options)
    send(agent,cmd)
    reply=receive(agent)
    assert reply['method']=='result'
    return record(reply,page)


def trial(page,agent,path,seed,enabled):
    # Keep prior hover outside the next task. This is fixture setup,
    # before loading and seeding the page, never an agent action.
    page.mouse.move(450,280)
    page.goto(path.as_uri())
    page.evaluate("""n=>{Math.seedrandom(n);core.setDataMode('test');core.startEpisodeReal()}""",seed)
    page.wait_for_function('WOB_TASK_READY === true',timeout=4000)
    goal=page.evaluate("""()=>{const u=core.getUtterance();return typeof u==='string'?u:u.utterance}""")
    page.wait_for_timeout(110)
    frame=digest(page.screenshot(clip=dict(x=0,y=0,width=160,height=210)))
    assert not page.evaluate('WOB_DONE_GLOBAL')
    page.evaluate(WATCH)
    row=ask(agent,page,goal,figures=enabled,answers=enabled)
    done,reward=page.evaluate('[WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
    return dict(row,enabled=enabled,instruction=digest(goal.encode()),source=digest(path.read_bytes()),
                frame=frame,done=done,reward=reward)


def public(args,stack,agent,page,log):
    root,_,files=inventory()
    previous=start(stack,'browserGoal.mjs',args.previous,*agent.args[-2:])
    assert receive(previous)['ready']
    arms=[('previous',previous),('candidate',agent)]
    for task in TASKS:
        for seed in range(args.seed,args.seed+args.count):
            for arm,pipe in arms[::1 if seed%2 else -1]:
                row=trial(page,pipe,root/files[task],seed,arm=='candidate' or not args.ablation)
                log(dict(row,task=task,arm=arm,seed=seed))
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def audit(rows):
    if not __debug__:
        raise RuntimeError('Use Python with assertions')
    assert len(rows)>0 and len(rows)%2==0
    totals={'previous':Counter(),'candidate':Counter()}
    seeds={k:set() for k in TASKS}
    wins=losses=same=0
    enabled=rows[0]['enabled'] if rows[0]['arm']=='previous' else rows[1]['enabled']
    for x,y in zip(rows[::2],rows[1::2]):
        if x['arm']=='candidate':
            x,y=y,x
        task=x['task']
        assert [x['arm'],y['arm']]==['previous','candidate']
        assert x['enabled']==enabled and y['enabled'] is True
        assert task in TASKS and x['seed'] not in seeds[task]
        seeds[task].add(x['seed'])
        assert all(x[k]==y[k] for k in ['instruction','task','seed','source'])
        assert all(len(r['frame'])==64 and len(r['source'])==64 and len(r['instruction'])==64 for r in (x,y))
        same+=int(x['frame']==y['frame'])
        results=[]
        for r in [x,y]:
            cnt=totals[r['arm']]
            success=r['status']=='SUCCESS'
            assert not r['preview']
            if success:
                assert trusted(r)
                finding=r['figure']
                assert finding==r['receipt']['figure'] and finding['operation']==TASKS[task]
                assert 0<=finding['matches']<=finding['items']<=48 and 1<=finding['radius']<=3
                assert r['events'][-1][-1]==finding.get('answer')
                if task=='count-shape':
                    assert str(finding['matches'])==finding['answer']
                assert r['receipt']['evidence']==('button' if 'answer' in finding else 'diagram')
                assert r['receipt']['role']==r['receipt']['evidence']
            cnt['clicked']+=int(any(e[0]=='click' for e in r['events']))
            cnt['no_input']+=int(not r['events'])
            cnt['unconfirmed_input']+=int(not success and bool(r['events']))
            full=r['done'] and r['reward']==1 and success
            cnt['miss']+=int(success and not full)
            cnt['full']+=int(full)
            cnt[task]+=int(full)
            results.append(full)
        wins+=int(not results[0] and results[1])
        losses+=int(results[0] and not results[1])
    expected=seeds[next(iter(TASKS))]
    assert expected and all(s==expected for s in seeds.values())
    assert len(expected)==max(expected)-min(expected)+1
    return dict(pairs=len(rows)//2,seeds=[min(expected),max(expected)],identical_frames=same,
                ablation=not enabled,gains=wins,losses=losses,**totals)


def fixture(kind):
    doc="""<!doctype html><meta charset=utf-8><style>
    body{padding:36px;background:white}button{margin:5px;width:64px;height:36px}
    svg,canvas{display:block}div.swatches{display:flex;gap:12px}
    div.swatches span{display:block;width:40px;height:42px;border:1px solid black}
    </style><main>"""
    circles=['<circle cx="40" cy="70" r="16" fill="red"/>',
             '<rect x="110" y="54" width="32" height="32" fill="blue"/>',
             '<circle cx="215" cy="70" r="16" fill="red"/>']
    if kind=='reverse':
        circles.reverse()
    if kind=='above':
        circles=['<circle cx="75" cy="20" r="14" fill="red"/>',
                 '<rect x="60" y="56" width="30" height="30" fill="blue"/>',
                 '<circle cx="75" cy="127" r="14" fill="red"/>']
    if kind=='extra-anchor':
        circles.append('<rect x="90" y="9" width="32" height="32" fill="blue"/>')
    if kind=='overlap':
        circles.append('<circle cx="113" cy="25" r="15" fill="red"/>')
    if kind=='case':
        circles=['<text x="38" y="58" font-size="22" fill="green">B</text>',
                 '<text x="130" y="58" font-size="22" fill="green">b</text>']
    if kind=='scaled':
        doc+='<svg viewBox="0 0 260 160" width="390" height="240">'
    else:
        doc+='<svg width="260" height="160">'
    doc+=''.join(circles)+'</svg>'
    if kind.startswith('count'):
        doc+='<div><button>2</button><button>1</button><button>0</button></div>'
    if kind.startswith('palette'):
        doc=doc.split('<svg')[0]+'<div class="swatches"><span style="background:blue" data-color="red"></span><span style="background:red" data-color="blue"></span></div>'
    if kind.startswith('polygon'):
        doc=doc.split('<svg')[0]+"""<canvas width="260" height="160"></canvas>
        <div><button>5</button><button>4</button><button>3</button></div>
        <script>
        const ctx=document.querySelector('canvas').getContext('2d');
        ctx.lineWidth=3;ctx.beginPath();"""
        doc+=("ctx.arc(128,77,61,0,Math.PI*2);" if kind=='polygon-round' else
              "ctx.moveTo(26,18);ctx.lineTo(218,36);ctx.lineTo(90,133);")
        doc+="ctx.closePath();ctx.stroke();</script>"
    doc+='''</main><script>
      const nodes=[...document.querySelectorAll('svg > *,button,.swatches span')];
      window.selected=[];window.bubbled=[];
      document.addEventListener('click',e=>bubbled.push([e.target.localName,e.clientX,e.clientY]));
      function choose(e){selected.push(nodes.indexOf(e.target))}
      for(const n of nodes)n.addEventListener('click',choose);
      const cover=(n,pass)=>{
        const r=n.getBoundingClientRect(),d=document.body.appendChild(document.createElement('i'));
        Object.assign(d.style,{position:'fixed',left:r.x+'px',top:r.y+'px',width:r.width+'px',
          height:r.height+'px',background:'white',pointerEvents:pass?'none':'auto'});
      };
      const change=()=>nodes[0].setAttribute('fill','blue');
      const down=fn=>window.addEventListener('mousedown',fn,{once:true});
    '''
    script={
        'blocked':'cover(nodes[0],false)','transparent':'cover(nodes[0],true)',
        'other-covered':'cover(nodes[2],true)','invisible':'nodes[0].style.opacity=0',
        'disabled':'nodes[0].setAttribute("aria-disabled","true")',
        'missing':'nodes[0].removeEventListener("click",choose)',
        'double':'nodes[0].addEventListener("click",()=>selected.push(-1))',
        'replace':'down(()=>nodes[0].replaceWith(nodes[0].cloneNode(true)))',
        'swap-handler':'down(()=>{nodes[0].removeEventListener("click",choose);nodes[0].addEventListener("click",()=>selected.push(-1))})',
        'paint':'down(change)','count-drift':'down(change)',
        'count-hidden':'cover(nodes[0],true)',
        'count-busy':'nodes[3].disabled=true',
        'count-spoof':'nodes[3].setAttribute("aria-label","Delete")',
        'count-twin':'nodes[4].innerText="2"',
        'count-indistinct':'nodes[3].style.color="transparent"',
        'palette-cover':'cover(nodes[1],true)','palette-twin':'nodes[0].style.background="red"',
        'polygon-change':'down(()=>ctx.clearRect(0,0,260,160))',
        'polygon-extra':'ctx.fillRect(85,65,6,6)',
    }.get(kind,'')
    return doc+script+'</script>'


LEFT='Click the red circle to the left of the blue rectangle.'
RIGHT='点击唯一的蓝色矩形右侧的红色圆形。'
COUNT='How many red circles are there?'
COLOR='点击红色块。'
SIDES='点击与多边形边数相符的按钮。'


def controls(temp,page,agent,log):
    def one(case,kind,goal,expected=None,**kw):
        f=temp/'trial.html'
        f.write_text(fixture(kind),encoding='utf8')
        page.goto(f.as_uri())
        page.evaluate(WATCH)
        frame=digest(page.screenshot())
        row=ask(agent,page,goal,**kw)
        got=page.evaluate('selected')
        preview=kw.get('mode')=='preview'
        post=kind in ['replace','swap-handler','paint','count-drift','polygon-change']
        bubble=page.evaluate('bubbled')
        if expected is None:
            clicks=[e for e in row['events'] if e[0]=='click']
            cleanup=(all(e[1:5]==[-8,-8,True,'html'] for e in clicks) and len(clicks)<=1
                     and row['receipt'].get('mouse',{}).get('release')=='cleanup')
            ok=(row['status']!='SUCCESS' and not got and not bubble and
                (cleanup and row['events'][0][0]=='pointerdown' if post else not row['events']))
        elif preview:
            ok=(row['preview'] and row['figure']['answer']==expected and not got and not row['events'])
        else:
            ok=row['status']=='SUCCESS' and got==[expected] and trusted(row)
        log(dict(row,case=case,frame=frame,selected=got,bubbled=bubble,goal=goal,expected=expected,passed=bool(ok)))
        return frame
    for kind,left,right in [('normal',0,2),('reverse',2,0),('scaled',0,2),('above',0,2)]:
        a=LEFT if kind!='above' else LEFT.replace('to the left of','above')
        b=RIGHT if kind!='above' else RIGHT.replace('右侧','下方')
        assert one(kind+'-first',kind,a,left)==one(kind+'-second',kind,b,right)
    for glyph,idx in [('B',0),('b',1)]:
        one('case-'+glyph,'case','Click the green '+glyph+'.',idx)
    one('no permission','normal',LEFT,figures=False)
    one('denied','normal',LEFT,grant=False)
    one('dry','normal',LEFT,dry=True)
    one('multiple','normal','Click the red circle.')
    one('not found','normal','Click the green rectangle.')
    one('no reference','normal','Click a small circle.')
    one('extra action','normal',LEFT+' Click again.')
    for kind in ['extra-anchor','overlap','blocked','transparent','other-covered','invisible',
                 'disabled','missing','double','replace','swap-handler','paint']:
        one(kind,kind,LEFT)
    one('question','count',COUNT,3)
    one('preview','count',COUNT,'2',answers=False,mode='preview')
    one('no answer grant','count',COUNT,answers=False)
    one('explicit','count','数出图中红色圆形的数量，点击对应的数字按钮。',3,answers=False)
    one('none','count','图中有多少个绿色圆形？',5)
    one('relative','count','How many red circles above the blue rectangle are there?')
    one('relative-count','count','图中有多少个蓝色矩形右侧的红色圆形？',4)
    for kind in ['count-drift','count-busy','count-spoof','count-twin','count-hidden','count-indistinct']:
        one(kind,kind,COUNT)
    one('palette','palette',COLOR,1)
    one('polygon','polygon',SIDES,2)
    for kind in ['palette-cover','palette-twin','polygon-round','polygon-extra','polygon-change']:
        one(kind,kind,COLOR if kind.startswith('palette') else SIDES)


def faults(temp,stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    f=temp/'transport.html'
    for kind,goal in [('normal',LEFT),('count',COUNT),('polygon',SIDES),('palette',COLOR)]:
        f.write_text(fixture(kind),encoding='utf8')
        for drop in [None,1,2]:
            page.goto(f.as_uri())
            page.evaluate(WATCH)
            send(pipe,dict(page=page.url,goal=goal,grant=True,figures=True,answers=True))
            sent=[]
            for _ in range(500):
                cmd=receive(pipe)
                if cmd['method']=='result':
                    break
                result=session.send(cmd['method'],cmd.get('params',{}))
                if cmd['method']=='Input.dispatchMouseEvent':
                    sent.append(cmd['params']['type'])
                    if len(sent)==drop:
                        send(pipe,{'error':True})
                        continue
                send(pipe,{'value':result})
            else:
                raise AssertionError('Unbounded requests')
            rec=record(cmd,page)
            count=len(page.evaluate('selected'))
            ok=(sent==['mousePressed','mouseReleased'] and count==int(drop!=1)
                and (rec['status']=='SUCCESS')==(drop is None) and (drop or trusted(rec)))
            bubble=page.evaluate('bubbled')
            log(dict(rec,case=kind,drop=drop,sent=sent,clicks=count,bubbled=bubble,passed=bool(ok and len(bubble)==count)))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0



def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class Store(App):
        def receive_form(self,body):
            self.number=json.loads(body)

        def on_save(self):
            if self.case=='no-write':
                return
            doc=dict(self.initial,answer=self.number+int(self.case=='wrong-answer'),other=self.case=='extra')
            self.commit(doc,export=self.case!='stale-export')

    db=Store(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    html=fixture('count').replace('selected.push(nodes.indexOf(e.target))',
        """selected.push(nodes.indexOf(e.target));
        fetch('/save',{method:'POST',body:JSON.stringify(Number(e.target.innerText))})
          .then(()=>document.title='Saved')""")
    page.context.unroute_all()
    page.route(db.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self'"}))
    for case in ['preview','ok','no-write','wrong-answer','stale-export','extra','wrong-before','wrong-binding']:
        db.reset(case,7432,'both')
        db.initial=dict(answer=-1,other=False,owner=db.marker)
        db.expected=dict(db.initial,answer=2)
        db.commit(db.initial)
        plan=dict(version=1,goal=COUNT,pageUrl=db.page,changes=[
            dict(pointer='/owner',before=db.marker,after=db.marker),
            dict(pointer='/answer',before=0 if case=='wrong-before' else -1,after=2)])
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        if case=='wrong-binding':
            plan['goal']=LEFT
        page.goto(db.page)
        page.evaluate(WATCH)
        row=ask(pipe,page,COUNT,binding=str(db.binding),plan=encode(plan),privateMarker=db.marker,
                mode='preview' if case=='preview' else 'execute')
        db.drain()
        entered=case not in ('wrong-before','wrong-binding','preview')
        if entered:
            page.wait_for_function("document.title==='Saved'",timeout=2000)
        matched=db.current()==db.expected==json.loads(db.storage.read_bytes())
        downstream=bool(row['receipt'].get('downstream_verified'))
        ok=(db.requests==(['/save'] if entered else []) and not db.errors and
            (row['status']=='SUCCESS')==(case in ('ok','preview')) and matched==downstream==(case=='ok') and
            (bool(row['events'])==entered) and (not entered or trusted(row)))
        log(dict(row,case=case,requests=db.requests,shown=page.title()=='Saved',matched=matched,
                 downstream=downstream,passed=bool(ok)))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def relations(temp,page,agent,log):
    """Change just the relation on a pair of identical seeded diagrams.
    Expected targets come from construction, never the plugin or a DOM query.
    """
    import random
    f=temp/'diagram.html'
    for seed in range(61241,61265):
        rng=random.Random(seed)
        vertical=seed%2==0
        color=rng.choice(['navy','green','red','purple','orange'])
        template=fixture('normal')
        extent=rng.choice([300,360,420,480])
        offset=rng.randrange(-12,13)
        def pt(u,v):
            return (v,u) if vertical else (u,v)
        marks=[]
        for pos,side in [(55,0),(265,1)]:
            x,y=pt(pos+rng.randrange(-20,21),rng.randrange(55,255))
            marks.append((side,f'<circle cx="{x}" cy="{y}" r="{rng.randrange(13,26)}" fill="{color}"/>'))
        x,y=pt(160+offset,rng.randrange(75,230))
        marks.append((-1,f'<rect x="{x-20}" y="{y-20}" width="40" height="40" fill="blue"/>'))
        for u,v in [(112,32),(207,275)]:
            x,y=pt(u,v)
            marks.append((-2,f'<circle cx="{x}" cy="{y}" r="12" fill="blue"/>'))
        rng.shuffle(marks)
        board=f'<svg viewBox="0 0 320 320" width="{extent}" height="{extent}">'+''.join(m[1] for m in marks)
        html=template.split('<svg')[0]+board+'</svg>'+template.split('</svg>')[1]
        f.write_text(html,encoding='utf8')
        expected=[next(i for i,(idx,_) in enumerate(marks) if idx==side) for side in [0,1]]
        frames=[]
        for side in [0,1]:
            goal='Click the '+color+' circle '+(('above','below') if vertical else
                    ('to the left of','to the right of'))[side]+' the blue rectangle.'
            page.mouse.move(850,560)
            page.goto(f.as_uri())
            page.evaluate(WATCH)
            frame=digest(page.screenshot())
            frames.append(frame)
            row=ask(agent,page,goal)
            got=page.evaluate('selected')
            ok=(row['status']=='SUCCESS' and got==[expected[side]] and trusted(row) and
                row['figure']['matches']==1 and frames[0]==frame)
            log(dict(row,case=f'{seed}-{side}',seed=seed,goal=goal,extent=extent,frame=frame,
                     source=digest(f.read_bytes()),expected=expected[side],selected=got,passed=bool(ok)))


def demo(page,agent,log):
    source=Path(__file__).resolve().parents[1]/'docs/browser-figure-demo.html'
    problems=[]
    page.on('pageerror',lambda e:problems.append(str(e)))
    for w,h in [(1120,760),(768,720),(375,800)]:
        page.set_viewport_size(dict(width=w,height=h))
        page.goto(source.as_uri())
        first=None
        for i in range(4):
            goal=page.locator('#goal').inner_text()
            page.evaluate(WATCH) if not i else page.evaluate('audit.length=0')
            frame=digest(page.locator('svg').screenshot())
            if not i:
                first=frame
            preview=ask(agent,page,goal,mode='preview')
            assert preview['preview'] and not preview['events']
            row=ask(agent,page,goal)
            traces=page.evaluate('trials')
            ok=(row['status']=='SUCCESS' and trusted(row) and len(traces)==i+1 and traces[-1]['ok']
                and row['figure']==preview['figure'] and (i!=1 or first==frame) and not problems
                and page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            log(dict(row,case=str(w)+'-'+str(i+1),goal=goal,preview_clean=True,
                     expected=traces[-1] if traces else None,frame=frame,passed=bool(ok)))
            if not ok:
                break


def catalog_audit(rows,archived=None):
    """Full registrations. No credit for click-only or reward-only outcomes."""
    if not __debug__:
        raise RuntimeError('Use Python with assertions')
    def arm(records,name):
        subset=[x for x in records if x['arm']==name]
        indexed={(x['task'],x['seed']):x for x in subset}
        tasks={t for t,_ in indexed}
        seeds={n for _,n in indexed}
        assert len(subset)==len(indexed)==len(tasks)*len(seeds)
        assert len(tasks)==128 and len(seeds)==3 and max(seeds)-min(seeds)==2
        for v in subset:
            assert v['outcome'] not in ['error','empty-instruction']
            full=v['done'] and v['reward']==1 and v['reported']
            assert v['passed']==(v['outcome']=='full')==bool(full)
            if v.get('figure'):
                assert v['figure']['operation']==TASKS[v['task']]
                if full:
                    assert v['events']==dict(click=1,input=0,change=0)
        return indexed,dict(full=sum(v['passed'] for v in subset),
            positive=sum(bool(v['done'] and v['reward']>0 and v['reported']) for v in subset),
            consecutive=sum(all(indexed[t,n]['passed'] for n in seeds) for t in tasks),
            counts=Counter(v['outcome'] for v in subset))
    assert len(rows)==(384 if archived else 768)
    base,old=arm(archived or rows,'candidate' if archived else 'previous')
    test,new=arm(rows,'candidate')
    assert base.keys()==test.keys()
    differences=[]
    for k,v in sorted(base.items()):
        r=test[k]
        assert r['source']==v['source'] and r['instruction']==v['instruction']
        if r['outcome']!=v['outcome']:
            differences.append(dict(task=k[0],seed=k[1],before=v['outcome'],after=r['outcome']))
    return dict(previous=old,candidate=new,pairs=len(test),seeds=sorted({n for _,n in test}),
        figure_gains=sum(test[k]['passed'] and not base[k]['passed'] for k in test if k[0] in TASKS),
        gained=sum(test[k]['passed'] and not base[k]['passed'] for k in test),
        lost=sum(base[k]['passed'] and not test[k]['passed'] for k in test),
        differences=differences)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--group',choices=['public','controls','faults','audit','catalog-audit','demo','state','relations'],required=True)
    parser.add_argument('--dist',type=Path,default=Path('dist'))
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--ablation',action='store_true')
    parser.add_argument('--seed',type=int,default=98971)
    parser.add_argument('--count',type=int,default=32)
    args=parser.parse_args()
    if not __debug__:
        raise RuntimeError('Use Python with assertions')
    if args.group in ('audit','catalog-audit'):
        records=list(map(json.loads,args.reference.read_bytes().splitlines()))
        if args.group=='catalog-audit':
            archived=list(map(json.loads,args.previous.read_bytes().splitlines())) if args.previous else None
            summary=catalog_audit(records,archived)
        else:
            summary=audit(records)
        with args.out.open('x',encoding='utf8',newline='\n') as out:
            print(json.dumps(summary,indent=2),file=out)
        print(summary)
        return
    stats=Counter()
    with ExitStack() as stack:
        agent,page=host(stack,args.dist)
        out=stack.enter_context(args.out.open('x',encoding='utf8',newline='\n'))
        def log(row):
            print(json.dumps(row,ensure_ascii=False,separators=(',',':')),file=out,flush=True)
            stats[row.get('arm',args.group),row.get('passed',row['status']=='SUCCESS')]+=1
            if row.get('passed') is False:
                print(row['case'],row['summary'],row['events'],flush=True)
        if args.group=='public':
            if not args.previous:
                parser.error('--previous required')
            public(args,stack,agent,page,log)
        else:
            page.set_viewport_size(dict(width=960,height=660))
            temp=Path(stack.enter_context(tempfile.TemporaryDirectory()))
            if args.group=='controls':
                controls(temp,page,agent,log)
            elif args.group=='relations':
                relations(temp,page,agent,log)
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

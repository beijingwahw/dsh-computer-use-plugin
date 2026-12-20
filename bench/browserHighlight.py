"""Matched text-drag episodes, independent range oracle and transport faults."""
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
import argparse
import json
import re
import tempfile
import time

from browserCatalog import inventory
from browserFigure import catalog_audit
from browserPanels import host, send, receive, start, digest

TASKS=('highlight-text','highlight-text-2')
WATCH="""()=>{
  const clean=s=>s.replace(/\\s+/gu,' ').trim();
  window.readSelection=()=>clean(getSelection().toString());
  window.events=[];
  for(const name of ['mousedown','mousemove','mouseup','click']){
    window.addEventListener(name,e=>{
      if(name==='mousemove'&&!e.buttons)return;
      events.push({type:e.type,x:e.clientX,y:e.clientY,trusted:e.isTrusted,
                   submit:e.target.matches('button'),selected:readSelection()});
    },true);
  }
  return [...document.querySelectorAll('p')].map(e=>clean(e.innerText));
}"""


def command(page,goal,**opts):
    return dict(dict(page=page.url,goal=goal,highlight=True,sequence=True,steps=2,
                     grant=True,mode='execute',text=True,literals=[goal,'PRIVATE-ARTICLE']),**opts)


def ask(page,pipe,goal,**opts):
    began=time.monotonic()
    send(pipe,command(page,goal,**opts))
    r=receive(pipe)
    assert r['method']=='result'
    return dict(status=r['status'],summary=r['summary'],receipt=r.get('receipt') or {},
                preview=r.get('highlight'),steps=r.get('steps',0),ms=round(1000*(time.monotonic()-began)))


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
                goal=page.evaluate('core.getUtterance()')
                assert isinstance(goal,str) and not page.evaluate('WOB_DONE_GLOBAL')
                paragraphs=page.evaluate(WATCH) or [page.locator('#randomText').inner_text().strip()]
                frame=digest(page.screenshot(clip=dict(x=0,y=50,width=160,height=160)))
                enabled=arm=='candidate' or not args.ablation
                r=ask(page,pipe,goal,highlight=enabled)
                page.wait_for_timeout(60)
                events,done,reward=page.evaluate('[events,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                log(dict(r,task=task,seed=seed,arm=arm,enabled=enabled,source=digest(path.read_bytes()),
                         goal=goal,frame=frame,paragraphs=paragraphs,events=events,done=done,reward=reward))
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def receipt(r,submit=True):
    assert r['selection_verified'] is True and r['verified'] is True and r['submit'] is submit
    assert r['entries']==[dict(event='observed',release='normal',ack=True)]*(1+int(submit))


def events(row,target,submit=True):
    receipt(row['receipt']['highlight'],submit)
    assert row['steps']==1+int(submit) and row['receipt']['event']=='observed'
    stream=row['events']
    assert all(e['trusted'] is True for e in stream)
    a,m,b=stream[:3]
    assert [e['type'] for e in stream[:3]]==['mousedown','mousemove','mouseup']
    assert all(not e['submit'] for e in stream[:3]) and a['selected']==''
    assert (m['x'],m['y'])==(b['x'],b['y'])!=(a['x'],a['y'])
    assert b['selected']==target
    tail=stream[3:]
    if tail and not tail[0]['submit']:
        assert tail[0]['type']=='click' and tail[0]['selected']==target
        tail=tail[1:]
    assert [e['type'] for e in tail]==(['mousedown','mouseup','click'] if submit else [])
    assert all(e['selected']==target and e['submit'] for e in tail)
    if submit:
        assert row['receipt']['mouse']['trusted_click'] is True
        assert len({(e['x'],e['y']) for e in tail})==1


def audit(rows,seed,count):
    index={(r['task'],r['seed'],r['arm']):r for r in rows}
    assert len(index)==len(rows)==count*4
    stats=Counter()
    for task in TASKS:
        for n in range(seed,seed+count):
            old,new=[index[task,n,k] for k in ('previous','candidate')]
            assert all(old[k]==new[k] for k in ['source','goal','frame','paragraphs'])
            assert all(re.fullmatch('[a-f0-9]{64}',new[k]) for k in ('source','frame'))
            assert new['enabled'] and old['status']!='SUCCESS' and not old['events'] and not old['done']
            paragraphs=new['paragraphs']
            if task==TASKS[0]:
                assert len(paragraphs)==1 and new['goal']=='Highlight the text in the paragraph below and click submit.'
                slot=0
            else:
                assert len(paragraphs)==3
                match=re.fullmatch(r'Highlight the text in the (1st|2nd|3rd) paragraph and click submit\.',new['goal'])
                slot=int(match[1][0])-1
            if new['status']=='SUCCESS':
                assert new['done'] is True and new['reward']==1
                events(new,paragraphs[slot])
                stats[task]+=1
            else:
                assert not new['done'] or new['reward']!=1
                stats['misses']+=1
    return dict(seed=seed,count=count,pairs=2*count,previous=0,candidate=sum(stats[t] for t in TASKS),counts=stats)


def catalog(rows):
    report=catalog_audit(rows)
    report.pop('figure_gains')
    report['highlight_gains']=sum(d['task'] in TASKS and d['after']=='full' for d in report['differences'])
    for r in rows:
        if r.get('highlight'):
            assert r['task'] in TASKS and r['arm']=='candidate'
        if r['task'] in TASKS and r['passed']:
            assert r['steps']==2 and r['highlight']['kind']=='paragraph'
            receipt(r['highlight'])
    return report


GOAL='Highlight "green fish" and click Submit.'


def fixture(page,path,script=''):
    path.write_text("""<!doctype html><meta charset="utf-8">
    <style>body{margin:24px;font:20px/1.5 Arial}button{padding:8px}</style>
    <h1>Article</h1><p>The blue sky. A green <strong>fish</strong>.</p><p>深蓝色的海。</p>
    <p>PRIVATE-ARTICLE</p><button>Submit</button>
    <script>
    const p=document.querySelector('p'),button=document.querySelector('button');
    window.saved=[];
    button.onclick=()=>saved.push(readSelection());
    """+script+'</script>',encoding='utf8')
    page.goto(path.as_uri())
    page.evaluate(WATCH)


def observe(page):
    page.wait_for_timeout(35)
    trace,selected,saved=page.evaluate('[events,readSelection(),saved]')
    return dict(events=trace,selected=selected,saved=saved)


def controls(page,path,agent,log):
    for case,goal,want in [
        ('english',GOAL,'green fish'),
        ('chinese','选中第2段中的「蓝色」。','蓝色'),
        ('word','Highlight the word "sky".','sky'),
        ('title','Highlight the title.','Article'),
        ('inside','Highlight "ish" within "fish".','ish'),
        ('sentence','Highlight the 2nd sentence.','A green fish.'),
        ('scoped','Highlight the first sentence of paragraph 2.','深蓝色的海。'),
        ('consecutive','选中第1至第2段。','The blue sky. A green fish. 深蓝色的海。'),
        ('literal','Highlight "green fish".','green fish'),
        ('prefix','Highlight the paragraph starting with "The blue".','The blue sky. A green fish.')]:
        fixture(page,path)
        submit=case=='english'
        row=dict(ask(page,agent,goal),case=case,**observe(page))
        try:
            assert row['status']=='SUCCESS' and row['selected']==want and row['saved']==([want] if submit else [])
            events(row,want,submit)
            passed=True
        except (AssertionError,KeyError,ValueError):
            passed=False
        log(dict(row,passed=passed))
    for case,opts in [('budget',dict(steps=1)),('grant',dict(grant=False)),('sequence',dict(sequence=False)),
                      ('permission',dict(highlight=False)),('preview',dict(mode='preview'))]:
        fixture(page,path)
        row=dict(ask(page,agent,GOAL,**opts),case=case,**observe(page))
        ok=(row['status']=='SUCCESS')==(case=='preview') and not row['events'] and not row['saved']
        if case=='preview':
            ok=ok and row['preview']['required_steps']==2
        log(dict(row,passed=ok))
    for case,script in {
        'duplicate':'p.after(p.cloneNode(true))',
        'interactive':'p.innerHTML="A <a href=#>green fish</a>."',
        'editable':'p.contentEditable="true"',
        'form':'document.body.append(document.createElement("input"))',
        'covered':'p.style.opacity="0"',
        'overlay':'const x=document.createElement("div");x.style="position:fixed;inset:0;background:white;pointer-events:none";document.body.append(x)',
        'rtl':'p.dir="rtl"',
        'previous-selection':'getSelection().selectAllChildren(p)',
        'handler':'p.addEventListener("mousedown",()=>{})',
        'command':'button.setAttribute("command","--x")',
        'label':'button.setAttribute("aria-label","Pay")',
        'two-buttons':'button.after(button.cloneNode(true))',
        'no-button':'button.remove()',
        'late-replace':'window.onmousedown=()=>p.replaceWith(p.cloneNode(true))',
        'late-handler':'window.onmouseup=()=>button.onclick=()=>saved.push("stale")',
        'late-mutate':'window.onmousemove=e=>{if(e.buttons)p.textContent="other"}',
        'late-clear':'window.onmouseup=()=>getSelection().removeAllRanges()',
        'late-untrusted':'window.onmousedown=()=>window.dispatchEvent(new MouseEvent("mouseup"))',
        'late-button':'button.addEventListener("focus",()=>getSelection().removeAllRanges())',
    }.items():
        fixture(page,path,script)
        row=dict(ask(page,agent,GOAL),case=case,**observe(page))
        ok=row['status']!='SUCCESS' and not row['saved'] and (case.startswith('late-') or not row['events'])
        log(dict(row,passed=ok))


def faults(stack,page,path,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    for drop in range(6):
        fixture(page,path)
        send(pipe,command(page,GOAL))
        sent=[]
        for _ in range(1200):
            cmd=receive(pipe)
            if cmd['method']=='result':
                break
            v=session.send(cmd['method'],cmd.get('params',{}))
            if cmd['method'].startswith('Input.'):
                sent.append(cmd['params']['type'])
                if len(sent)==drop:
                    send(pipe,{'error':True})
                    continue
            send(pipe,{'value':v})
        else:
            raise AssertionError('Unbounded transport')
        row=dict(cmd,case=drop,**observe(page))
        ok=(sent.count('mousePressed')==sent.count('mouseReleased')==1+int(drop in (0,4,5)) and
            sent[-1]=='mouseReleased' and len(sent)==[5,2,3,3,5,5][drop] and
            (row['status']=='SUCCESS')==(drop==0) and len(row['saved'])==int(drop in (0,5)))
        log(dict(row,sent=sent,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class Store(App):
        def receive_form(self,body):
            self.selection=json.loads(body)

        def on_save(self):
            if self.case!='no-write':
                doc=dict(self.initial,selection='wrong' if self.case=='wrong' else self.selection,other=self.case=='extra')
                self.commit(doc,export=self.case!='stale')

    db=Store(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    html="""<!doctype html><meta charset="utf-8">
    <style>body{margin:20px;font:20px/1.5 Arial}button{padding:8px}</style>
    <p>A green <strong>fish</strong>.</p>
    <button>Submit</button>
    <script>
    document.querySelector('button').onclick=()=>{
      const value=getSelection().toString();
      fetch('/save',{method:'POST',body:JSON.stringify(value)}).then(()=>document.title='Saved')
    };
    </script>"""
    page.context.unroute_all()
    page.route(db.page,lambda route:route.fulfill(body=html,content_type='text/html'))
    for case in ['preview','ok','wrong','no-write','extra','stale','before','binding','checkpoint','final-only']:
        db.reset(case,9871,'both')
        db.initial=dict(selection='empty',other=False,owner=db.marker)
        db.expected=dict(db.initial,selection='green fish')
        db.commit(db.initial)
        changes=[dict(pointer='/selection',before='unexpected' if case=='before' else 'empty',after='green fish')]
        goal=GOAL
        plan=dict(version=2,goal=goal,pageUrl=db.page,steps=[[],changes])
        if case=='checkpoint':
            plan['steps'][0]=[dict(pointer='/other',before=False,after=True)]
        if case=='final-only':
            plan=dict(version=1,goal=goal,pageUrl=db.page,changes=changes)
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        if case=='binding':
            plan['goal']='Highlight the first paragraph.'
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


def typography(page,path,agent,log):
    # Use the same instruction across line breaks, fonts, writing systems
    # and decoy strings. Score each trial without looking at candidate geometry.
    import itertools
    for i,(width,family,size) in enumerate(itertools.product(
        (188,327,485),('Arial','Georgia','Consolas'),(15,21))):
        for j,(goal,body,want) in enumerate([
            ('Highlight "green fish" and click Submit.','Before the green <b>fish</b> came back.','green fish'),
            ('Highlight "ish" within "finish" and click Submit.','She can finish this.','ish'),
            ('选中第2段中的「蓝色的海」，点击「提交」。','穿过远山，望见了蓝色的海。','蓝色的海'),
            ('Highlight the second paragraph and click Submit.','Mixed Latin • café 17.','Mixed Latin • café 17.')]):
            case=i*4+j
            button='提交' if j==2 else 'Submit'
            path.write_text(f"""<!doctype html><meta charset="utf-8">
            <style>body{{margin:28px;width:{width}px;font:{size}px/1.55 {family}}}
            button{{padding:12px}}</style>
            <p>Article opening.</p><p>{body}</p><button>{button}</button>
            <script>window.saved=[];document.querySelector('button').onclick=()=>saved.push(readSelection())</script>
            """,encoding='utf8')
            page.goto(path.as_uri())
            page.evaluate(WATCH)
            row=dict(ask(page,agent,goal),case=case,width=width,font=family,size=size,goal=goal,want=want,**observe(page))
            try:
                assert row['status']=='SUCCESS' and row['selected']==want and row['saved']==[want]
                events(row,want)
                passed=True
            except (AssertionError,KeyError,ValueError):
                passed=False
            log(dict(row,passed=passed))


def counterfactual(page,path,agent,log):
    # All three arms share the command and the rendered page until pointer-down.
    # The selection may be moved onto identical text in a different paragraph.
    goal='Highlight "green fish" in the second paragraph and click Submit.'
    for i in range(12):
        arms=['untouched','same-text-elsewhere','cleared']
        for case in arms[i%3:]+arms[:i%3]:
            path.write_text(f"""<!doctype html><meta charset="utf-8">
            <style>body{{margin:24px;font:{15+i}px/1.6 Arial}}button{{padding:8px}}</style>
            <p>A green fish.</p><p>A green fish.</p><button>Submit</button>
            <script>
            const ps=document.querySelectorAll('p'),button=document.querySelector('button');
            window.saved=[];
            button.onclick=()=>saved.push([readSelection(),ps[1].contains(getSelection().anchorNode)]);
            window.addEventListener('mouseup',()=>{{
              const mode='{case}';
              const s=getSelection();
              if(mode==='cleared')s.removeAllRanges();
              if(mode==='same-text-elsewhere')s.setBaseAndExtent(ps[0].firstChild,2,ps[0].firstChild,12);
            }},{{once:true}});
            </script>""",encoding='utf8')
            page.goto(path.as_uri())
            page.evaluate(WATCH)
            before=digest(page.screenshot())
            row=dict(ask(page,agent,goal),case=case,index=i,frame=before,**observe(page))
            log(row)


def compare(rows):
    index={(r['index'],r['case']):r for r in rows}
    assert len(rows)==len(index)==36
    for i in range(12):
        a,b,c=[index[i,k] for k in ['untouched','same-text-elsewhere','cleared']]
        assert a['frame']==b['frame']==c['frame']
        assert a['events'][:3]==b['events'][:3]==c['events'][:3]
        assert a['status']=='SUCCESS' and a['saved']==[['green fish',True]]
        events(a,'green fish')
        assert b['selected']=='green fish' and c['selected']==''
        for r in [b,c]:
            assert r['status']!='SUCCESS' and not r['saved'] and not any(e['submit'] for e in r['events'])
            h=r['receipt']['highlight']
            assert not h['verified'] and not h['selection_verified'] and len(h['entries'])==1
    return dict(triples=12,matched=12,correct_submits=12,prevented_submits=24)


def main():
    if not __debug__:
        raise RuntimeError('Use Python with assertions')
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--group',choices=['public','controls','faults','state','typography','counterfactual','compare','audit','catalog'],required=True)
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--seed',type=int,default=108151)
    parser.add_argument('--count',type=int,default=24)
    parser.add_argument('--ablation',action='store_true')
    args=parser.parse_args()
    if args.group in ['audit','catalog','compare']:
        records=[json.loads(l) for l in args.reference.read_bytes().splitlines()]
        result=compare(records) if args.group=='compare' else catalog(records) if args.group=='catalog' else audit(records,args.seed,args.count)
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
            ok=row.get('passed',row['status']=='SUCCESS')
            stats[row.get('arm',args.group),ok]+=1
            if row.get('passed') is False:
                print(row['case'],row['summary'],flush=True)
        path=Path(stack.enter_context(tempfile.TemporaryDirectory()))/'selection.html'
        if args.group=='public':
            public(args,stack,page,agent,log)
        elif args.group=='controls':
            controls(page,path,agent,log)
        elif args.group=='counterfactual':
            counterfactual(page,path,agent,log)
        elif args.group=='typography':
            page.set_viewport_size(dict(width=760,height=620))
            typography(page,path,agent,log)
        elif args.group=='state':
            state(path.parent,stack,page,agent,args.dist,log)
        else:
            faults(stack,page,path,args.dist,log)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if any(not result and k in ('controls','faults','state') for k,result in stats):
        raise SystemExit(1)


if __name__=='__main__':
    main()

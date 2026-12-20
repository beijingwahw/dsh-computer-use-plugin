"""Date picker evaluation. Only the page URL and unmodified instruction reach
the action agent. Page-side click observations are independent of its receipts.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
from datetime import datetime
import json
from pathlib import Path
import re
import tempfile
import time

from browserCatalog import inventory
from browserPanels import host, start, receive, send, digest

TASKS=('choose-date','choose-date-easy','choose-date-medium','choose-date-nodelay')
DEMO=Path(__file__).resolve().parents[1]/'docs/browser-calendar-demo.html'
GOAL='选择日期「2028年2月29日」，点击「应用」。'
WATCH="""()=>{
  window.events=[];
  const field=document.querySelector('input');
  const value=()=>field.value;
  const text=q=>document.querySelector(q)?.innerText||'';
  const month=()=>{
    const panel=document.querySelector('.ui-datepicker,#picker');
    return !panel.getClientRects().length?'':(text('.ui-datepicker-month,#month')+' '+text('.ui-datepicker-year,#year')).trim();
  };
  window.inspectDate=()=>({value:value(),month:month()});
  for(const type of ['click','input','change','keydown']){
    window.addEventListener(type,e=>{
      const target=e.target.closest('a,button,input');
      const action=target===field?'open':target?.matches('.ui-datepicker-prev,#back')?'previous':
        target?.matches('.ui-datepicker-next,#next')?'next':target?.closest('td')?'pick':
        target?.matches('button')?'submit':'other';
      events.push([e.type,action,target?.innerText??'',e.isTrusted,month(),value()]);
    },true);
  }
  return inspectDate();
}"""


def command(page,goal,**opts):
    return dict(dict(page=page.url,goal=goal,calendar=True,explore=True,sequence=True,steps=20,
                     grant=True,mode='execute',text=True,literals=[goal,'2028-02-29']),**opts)


def ask(page,pipe,goal,**opts):
    began=time.monotonic()
    send(pipe,command(page,goal,**opts))
    r=receive(pipe)
    assert r['method']=='result'
    return dict(status=r['status'],summary=r['summary'],receipt=r.get('receipt') or {},
                preview=r.get('calendar'),steps=r.get('steps',0),ms=round(1000*(time.monotonic()-began)))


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
                result=ask(page,pipe,goal,calendar=enabled,dateOrder='mdy',literals=[goal.split(' ')[1]])
                page.wait_for_timeout(100)
                events,after,done,reward=page.evaluate('[events,inspectDate(),WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
                log(dict(result,task=task,seed=seed,arm=arm,enabled=enabled,source=digest(path.read_bytes()),
                         goal=goal,frame=frame,before=before,after=after,events=events,done=done,reward=reward))
    previous.stdin.close()
    assert previous.wait(timeout=10)==0


def check_receipt(r,n):
    expected=['open']+['previous']*(n-3)+['pick','submit']
    assert r['verified_at_submit'] is True and len(r['entries'])==n
    for i,row in enumerate(r['entries']):
        assert row==dict(stage=expected[i],remaining=n-i if i else 3,event='observed',verified=True)


def verify_run(r):
    literal=re.fullmatch(r'Select (\d\d/\d\d/\d{4}) as the date and hit submit\.',r['goal'])[1]
    target=datetime.strptime(literal,'%m/%d/%Y')
    assert r['before']==dict(value='',month='')
    events=r['events']
    assert isinstance(events,list)
    assert r['status'] in ('SUCCESS','FAILED') and type(r['done']) is bool
    assert type(r['reward']) in (int,float) and type(r['steps']) is int
    success=r['status']=='SUCCESS'
    if not events:
        assert not success and not r['done'] and not r['receipt'] and r['after']==r['before']
        return dict(full=0,clicks=0,turns=0)
    # Reconstruct the shortest path using the first displayed month and the
    # original goal. No step count or day from the agent is used as an oracle.
    first=events[0][4]
    year,month=datetime.strptime(first,'%B %Y').year,datetime.strptime(first,'%B %Y').month
    start=year*12+month-1
    end=target.year*12+target.month-1
    assert 0<=start-end<=18
    def stamp(k):
        return datetime(k//12,k%12+1,1).strftime('%B %Y')
    expected=[['click','open','',True,first,'']]
    expected.extend(['click','previous','Prev',True,stamp(k),''] for k in range(start,end,-1))
    expected.append(['click','pick',str(target.day),True,stamp(end),''])
    expected.append(['click','submit','Submit',True,'',literal])
    assert events==expected[:len(events)] and all(e[3] is True for e in events)
    if success:
        assert r['enabled'] and r['done'] and r['reward']==1 and r['after']==dict(value=literal,month='')
        assert events==expected and r['steps']==len(expected)
        receipt=r['receipt']
        assert receipt['event']=='observed' and receipt['input_mode']=='native'
        assert receipt['mouse']['stage']=='verified' and receipt['mouse']['trusted_click'] is True
        check_receipt(receipt['calendar'],len(events))
    return dict(full=int(success),clicks=len(events),turns=sum(e[1]=='previous' for e in events))


def audit(records):
    assert len(records)>=8 and len(records)%8==0
    indexed={(r['task'],r['seed'],r['arm']):r for r in records}
    seeds={r['seed'] for r in records}
    assert len(records)==len(indexed)==8*len(seeds) and max(seeds)-min(seeds)==len(seeds)-1
    arms=['previous','candidate']
    totals={k:Counter() for k in arms}
    result={t:Counter() for t in TASKS}
    enabled=set()
    same=0
    for t in TASKS:
        assert len({r['source'] for r in records if r['task']==t})==1
        for seed in sorted(seeds):
            a,b=[indexed[t,seed,k] for k in arms]
            assert b['enabled'] and all(a[k]==b[k] for k in ['goal','before','source'])
            assert all(type(r['enabled']) is bool and all(re.fullmatch('[a-f0-9]{64}',r[k])
                       for k in ['frame','source']) for r in (a,b))
            enabled.add(a['enabled'])
            same+=a['frame']==b['frame']
            for row in (a,b):
                metrics=verify_run(row)
                totals[row['arm']].update(metrics)
                result[t][row['arm']]+=metrics['full']
    assert len(enabled)==1
    return dict(**totals,ablation=not enabled.pop(),equal_frames=same,pairs=len(records)//2,
                seeds=[min(seeds),max(seeds)],by_task=result)


def catalog(records):
    from browserFigure import catalog_audit
    report=catalog_audit(records)
    report.pop('figure_gains')
    report['calendar_gains']=sum(d['task'] in TASKS and d['after']=='full' for d in report['differences'])
    for r in records:
        if r.get('calendar'):
            assert r['task'] in TASKS and r['arm']=='candidate'
        if r['task'] in TASKS and r['passed']:
            assert r['events']==dict(click=r['steps'],input=0,change=0)
            check_receipt(r['calendar'],r['steps'])
    return report


def demo(page,frag=''):
    page.goto(DEMO.as_uri()+frag)
    page.reload()
    return page.evaluate(WATCH)


def controls(page,agent,log):
    def case(name,expected,script='',goal=GOAL,frag='',value='',**opts):
        demo(page,frag)
        if script:
            page.evaluate('()=>{'+script+'}')
        before=page.evaluate('inspectDate()')
        result=ask(page,agent,goal,**opts)
        events,after,lines,overflow=page.evaluate(
            '[events,inspectDate(),trace.innerText,document.documentElement.scrollWidth>innerWidth]')
        actions=[e[1] for e in events if e[1]!='other']
        clicked=[[e[1],e[2]]for e in events if e[1]=='submit']
        preview=opts.get('mode')=='preview'
        ok=(actions==expected and (result['status']=='SUCCESS')==(bool(clicked) or preview) and
            bool(clicked)==('submit' in expected) and all(e[3] and e[0]=='click' for e in events) and
            after['value']==(value or before['value']) and not overflow)
        if preview:
            ok=ok and not events and result['preview']==dict(minimum_steps=3,month_limit=18,first='open',date_order='iso')
        if clicked:
            ok=ok and events[-1][-1]==value and result['receipt']['calendar']['verified_at_submit']
        log(dict(result,case=name,events=events,after=after,before=before,lines=lines,expected=expected,passed=ok))

    good=['open','next','next','pick','submit']
    for width in [375,800,1280]:
        page.set_viewport_size(dict(width=width,height=820))
        case('leap-'+str(width),good,value='2028-02-29')
        case('jump-'+str(width),good[:2],frag='#fault')
    case('preview',[],mode='preview')
    case('reverse',['open','previous','pick','submit'],goal='选择日期2027-11-19，点击「应用」。',value='2027-11-19')
    case('same',['open','pick','submit'],goal='选择日期2027-12-31，点击「应用」。',value='2027-12-31')
    case('longest',['open']+['next']*18+['pick','submit'],goal='选择日期2029-06-05，点击「应用」。',steps=21,value='2029-06-05')
    case('async',good,"const n=$('next'),old=n.onclick;n.onclick=()=>setTimeout(old,195)",value='2028-02-29')
    case('busy',good,"const n=$('next'),old=n.onclick;n.onclick=()=>{panel.ariaBusy='true';setTimeout(()=>{old();panel.ariaBusy='false'},150)}",value='2028-02-29')
    case('mdy',good,goal='选择日期02/29/2028，点击「应用」。',dateOrder='mdy',value='2028-02-29')
    case('dmy',good,goal='选择日期29/02/2028，点击「应用」。',dateOrder='dmy',value='2028-02-29')
    case('unknown-order',[],goal='选择日期02/10/2028，点击「应用」。')
    case('invalid-day',[],goal='选择日期2029-02-29，点击「应用」。')
    case('limit',good[:1],goal='选择日期2029-07-01，点击「应用」。',steps=25)
    for name,opts in [('grant',dict(grant=False)),('disabled',dict(calendar=False)),('sequence',dict(sequence=False)),
                      ('explore',dict(explore=False)),('dry',dict(dry=True)),('budget',dict(steps=2))]:
        case(name,[],**opts)
    case('too-few-after-open',good[:1],steps=4)
    for name,script in [('second-field',"document.body.append(box.cloneNode())"),
                        ('second-apply',"document.body.append($('apply').cloneNode(true))"),
                        ('writable',"box.readOnly=false"),('disabled-field',"box.disabled=true"),
                        ('disabled-submit',"$('apply').disabled=true"),('wrong-title',"box.ariaLabel='Password'"),
                        ('hidden-control',"box.style.opacity=0"),('foreign-frame',"document.body.append(document.createElement('iframe'))"),
                        ('has-value',"box.value='2027-12-10'"),('wrong-role',"panel.role='dialog'"),
                        ('no-apply-handler',"$('apply').onclick=null"),('false-submit',"$('apply').innerText='删除'"),
                        ('hidden-button',"$('apply').style.visibility='hidden'"),
                        ('extra-field',"const x=document.createElement('input');x.type='hidden';document.body.append(x)"),
                        ('already-open',"panel.hidden=false;render()"),
                        ('double-handler',"$('apply').addEventListener('click',()=>{})")]:
        case(name,[],script)
    hook="const old=box.onclick;box.onclick=()=>{old();"
    for name,script in [('duplicate-day',"panel.querySelector('td button').innerText='2'"),
                        ('disabled-next',"$('next').disabled=true"),('weekdays',"panel.querySelector('th').innerText='一'"),
                        ('renamed',"$('apply').innerText='确认'"),('handler',"$('apply').onclick=()=>{}"),
                        ('clone',"$('apply').replaceWith($('apply').cloneNode(true))"),
                        ('hidden-next',"$('next').style.opacity='0'"),('bad-year',"$('year').innerText='2026年'"),
                        ('bad-month',"$('month').innerText='三月'"),('bad-cell',"panel.querySelector('td').colSpan=2"),
                        ('missing-nav',"$('next').remove()"),
                        ('blocked',"const r=$('next').getBoundingClientRect();const el=document.createElement('div');el.style='position:fixed;pointer-events:none;z-index:9999;background:black;inset:'+r.top+'px auto auto '+r.left+'px;width:60px;height:42px';document.body.append(el)"),
                        ('moved',"box.style.width='8px';$('apply').style.width='150px'")]:
        case(name,good[:1],hook+script+'}')
    case('wrong-way',good[:2],"$('next').onclick=$('back').onclick")
    case('stalled',good[:2],"$('next').onclick=()=>{}")
    case('disabled-leap',good[:3],"const old=render;render=()=>{old();if(serial===2028*12+1)panel.querySelectorAll('td button')[28].disabled=true}")
    case('changed-day',good[:4],"panel.addEventListener('click',e=>{if(e.target.closest('td'))box.value='2028-02-28'})",value='2028-02-28')
    case('mid-press',good[:4],"document.addEventListener('mousedown',e=>{if(e.target===$('apply'))box.value='2028-02-25'},true)",value='2028-02-25')
    case('replace-on-down',good[:1],"document.addEventListener('mousedown',e=>{if(e.target===$('next'))$('next').replaceWith($('next').cloneNode(true))},true)")


def faults(stack,page,dist,log):
    pipe=start(stack,'browserGoal.mjs',dist)
    assert receive(pipe)['ready']
    session=page.context.new_cdp_session(page)
    for drop in [None,*range(1,11)]:
        demo(page)
        send(pipe,command(page,GOAL))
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
        events,after,lines=page.evaluate('[events,inspectDate(),trace.innerText]')
        steps=10 if drop is None else (drop+1)//2*2
        submitted='应用 2028-02-29' in lines
        wanted=['open','next','next','pick','submit'][:5 if drop is None else drop//2]
        ok=(sent==['mousePressed','mouseReleased']*(steps//2) and submitted==(drop is None or drop==10) and
            [e[1] for e in events if e[1]!='other']==wanted and (cmd['status']=='SUCCESS')==(drop is None))
        log(dict(case='transport',drop=drop,sent=sent,status=cmd['status'],summary=cmd['summary'],
                 receipt=cmd.get('receipt'),events=events,submitted=submitted,after=after,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def state(temp,stack,page,base,dist,log):
    from browserState import App,encode

    class Store(App):
        def receive_form(self,body):
            self.day=json.loads(body)

        def on_save(self):
            if self.case!='no-write':
                doc=dict(self.initial,date='2028-02-28' if self.case=='wrong' else self.day,other=self.case=='extra')
                self.commit(doc,export=self.case!='stale')

    db=Store(temp,stack)
    pipe=start(stack,'browserGoal.mjs',dist,*base.args[-2:],db.database)
    assert receive(pipe)['ready']
    html=DEMO.read_text(encoding='utf8').replace('</script>',"""
      const old=$('apply').onclick;
      $('apply').onclick=()=>{
        old();
        fetch('/save',{method:'POST',body:JSON.stringify(box.value)}).then(()=>document.title='Saved')
      };
    </script>""")
    page.context.unroute_all()
    page.route(db.page,lambda route:route.fulfill(body=html,content_type='text/html'))
    for case in ['preview','ok','wrong','no-write','extra','stale','before','binding','checkpoint','final-only']:
        db.reset(case,9871,'both')
        db.initial=dict(date='',other=False,owner=db.marker)
        db.expected=dict(db.initial,date='2028-02-29')
        db.commit(db.initial)
        changes=[dict(pointer='/date',before='2028-02-28' if case=='before' else '',after='2028-02-29')]
        plan=dict(version=2,goal=GOAL,pageUrl=db.page,steps=[[],changes])
        if case=='checkpoint':
            plan['steps'][0]=[dict(pointer='/other',before=False,after=True)]
        if case=='final-only':
            plan=dict(version=1,goal=GOAL,pageUrl=db.page,changes=changes)
        db.binding.write_text(encode(dict(stateFile=str(db.storage),**plan)),encoding='utf8')
        if case=='binding':
            plan['goal']=GOAL.replace('29','28')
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
        events=page.evaluate('events')
        expected=['open','next','next','pick','submit'][:5 if submit else 4 if case=='checkpoint' else 0]
        ok=(not db.errors and db.requests==(['/save'] if submit else []) and
            (row['status']=='SUCCESS')==(case in ['preview','ok']) and
            verified==matched==(case=='ok') and [e[1]for e in events]==expected)
        log(dict(row,case=case,events=events,requests=db.requests,shown=page.title()=='Saved',
                 matched=matched,verified=verified,passed=ok))
    pipe.stdin.close()
    assert pipe.wait(timeout=10)==0


def libraries(temp,page,agent,log,archives):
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
        for i in range(14):
            first=i%7
            anim=['','fadeIn','slideDown'][i%3]
            order,fmt,pattern=[('iso','yy-mm-dd','%Y-%m-%d'),('mdy','mm/dd/yy','%m/%d/%Y'),
                               ('dmy','dd/mm/yy','%d/%m/%Y')][(i//2)%3]
            delta=[2,-1,0,4,-3,1,-2][first]
            start=2027*12+11
            year,month=divmod(start+delta,12)
            target=datetime(year,month+1,29 if delta==2 else 10+i)
            literal=target.strftime(pattern)
            start_day='new Date(2027,11,1)'
            width=420 if i%2 else 950
            page.set_viewport_size(dict(width=width,height=800))
            goal='Choose '+literal+' from the calendar and click Apply.'
            source=folder/'independent.html'
            source.write_text("""<!doctype html><meta charset="utf-8"><link rel=stylesheet href=jquery-ui.css>
              <script src=../jquery/jquery.min.js></script><script src=jquery-ui.min.js></script>
              <style>body{margin:24px}input,button{height:40px;font-size:16px}</style>
              <label for=d>Date</label><input id=d readonly type=text><button type=button id=s>Apply</button>
              <script>$('#d').datepicker({defaultDate:%s,firstDay:%d,dateFormat:'%s',showAnim:'%s'});
              document.getElementById('s').onclick=()=>{document.title=document.getElementById('d').value};
              </script>"""%(start_day,first,fmt,anim),encoding='utf8')
            page.goto(source.as_uri())
            before=page.evaluate(WATCH)
            assert page.evaluate('$.ui.version')==version and page.evaluate('$.fn.jquery')=='3.7.1'
            row=ask(page,agent,goal,dateOrder='' if order=='iso' else order,literals=[literal,target.date().isoformat()])
            events,after,saved=page.evaluate('[events,inspectDate(),document.title]')
            def stamp(n):
                return datetime(n//12,n%12+1,1).strftime('%B %Y')
            expected=[['click','open','',True,stamp(start),'']]
            step=1 if delta>0 else -1
            for n in range(start,start+delta,step):
                expected.append(['click','next' if step>0 else 'previous','Next' if step>0 else 'Prev',True,stamp(n),''])
            expected.extend([['click','pick',str(target.day),True,stamp(start+delta),''],
                             ['click','submit','Apply',True,'',literal]])
            ok=(events==expected and after==dict(value=literal,month='') and saved==literal and
                row['status']=='SUCCESS' and row['steps']==len(expected) and row['receipt']['calendar']['verified_at_submit'])
            log(dict(row,case=version+'-'+str(i),version=version,checksum=checksum,width=width,goal=goal,
                     first=first,animation=anim,date_order=order,events=events,expected=expected,before=before,
                     after=after,saved=saved,passed=ok))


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
    parser.add_argument('--seed',type=int,default=103711)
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
        elif args.group=='controls':
            controls(page,agent,log)
        elif args.group=='faults':
            faults(stack,page,args.dist,log)
        elif args.group=='state':
            state(temp,stack,page,agent,args.dist,log)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
    print(stats)
    if not stats or args.group!='public' and stats[args.group,False]:
        raise SystemExit(1)


if __name__=='__main__':
    main()

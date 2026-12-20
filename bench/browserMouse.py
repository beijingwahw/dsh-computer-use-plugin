"""Browser mouse delivery vs DOM on the same local tasks, plus staged
state changes scored against independently reopened SQLite snapshots.
"""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import sqlite3
import tempfile

from browserPanels import host, receive, digest
from browserReach import PUBLIC, ask, open_task, score
from browserState import App, encode
from playwright.sync_api import sync_playwright
from pointReviewBrowser import start


def delivered(row):
    receipt = row.get('receipt', {})
    entries = receipt.get('sequence', {}).get('entries', [receipt])
    return [e for e in entries if e.get('event')=='observed']


def verify(row, events, native):
    assert len(events)==len(delivered(row)), (events,row)
    for event, entry in zip(events, delivered(row)):
        assert event[2]==native
        if native:
            point=entry['point']
            assert event[3:]==[point['x'],point['y']]
            assert entry['mouse']==dict(press='acknowledged', release='normal',
                release_acknowledged=True, trusted_click=True, stage='verified')
        else:
            assert 'mouse' not in entry


def trial(agent, page, root, split, task, seed, native):
    raw, frame = open_task(root,page,task,seed)
    labels = [raw.split('"')[1]] if task=='click-button' else ['ONE','TWO']
    row = ask(agent,page,raw,not native,native=native)
    events=page.evaluate('eventsSeen')
    result=score(page,labels,native)
    assert result['order'] and result['events']==len(events)
    verify(row, events, native)
    if row['status']=='SUCCESS':
        assert len(events)==len(labels) and result['done']
    return dict(row, split=split, task=task, seed=seed, frame=frame, native=native,
                trusted_events=sum(e[2] for e in events), **result)


def public(args, agent, page):
    tasks = (
        ('holdout','click-button-sequence',range(43000,43064)),
        ('holdout','click-button',range(43100,43132)),
    ) if args.holdout else PUBLIC
    for split, task, seeds in tasks:
        if args.timing and task!='button-delay':
            continue
        for seed in seeds:
            if not args.timing and not args.holdout:
                yield trial(agent,page,args.root,split,task,seed,args.native)
                continue
            # Same release, agent, page and seed. Alternate which mode goes first.
            first=bool(seed%2)
            pair=[trial(agent,page,args.root,split,task,seed,native) for native in (first,not first)]
            assert all(pair[0][k]==pair[1][k] for k in ('instruction','frame'))
            yield from pair


def controls(agent,page):
    """Interventions at pointerdown, mousedown and pointerup. Check the
    application's own listeners separately from the input receipts."""
    demo=Path(__file__).resolve().parents[1]/'docs/browser-mouse-demo.html'
    goal='Click button "Review", then click button "Finish", then verify status "Done".'
    page.set_viewport_size(dict(width=920,height=720))
    page.goto(demo.as_uri())
    raw=page.locator('#instruction').inner_text()
    preview=ask(agent,page,raw,False,native=True,mode='preview')
    assert not page.evaluate('window.eventsSeen.length') and preview['preview']
    row=ask(agent,page,raw,False,native=True)
    events=page.evaluate('window.eventsSeen')
    assert row['status']=='SUCCESS' and len(events)==3 and row['receipt']['status_verified'],row
    verify(row,events,True)
    yield dict(row,case='demo',events=3)
    cases=[
        ('ordinary',True,2), ('preview',True,0), ('no-grant',False,0), ('dry-run',False,0),
        ('nested',True,2), ('capture',True,2), ('broken-capture',False,0),
        ('early-status',False,0), ('motion',False,0), ('changed-id',False,0),
        ('swap',False,0), ('disabled',False,0), ('replace-handler',False,0),
        ('replace-on-up',False,0), ('fake',False,0), ('passthrough',False,0),
        ('mask',False,0), ('cancel',False,0), ('on-up',False,0),
        ('second-press',False,1), ('second-mask',False,1), ('bad-status',False,2),
        ('initial-cover',False,0), ('fresh',True,2),
    ]
    for case,ok,clicks in cases:
        page.goto(demo.as_uri())
        page.set_content('<button id="review">Review</button><button id="finish">Finish</button><p role="status">Ready</p>')
        page.evaluate("""test=>{
          window.audit=[];
          window.commits=0;
          const [a,b]=document.querySelectorAll('button'), s=document.querySelector('p');
          if (test==='nested') {a.innerHTML='<span>Review</span>';b.innerHTML='<span>Finish</span>';}
          for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
            document.addEventListener(type,e=>audit.push([type,e.target.closest('button')?.innerText,e.isTrusted,e.clientX,e.clientY]),true);
          }
          const mask=(pass=false)=>{
            const m=document.createElement('div');
            m.style.cssText='position:fixed;inset:0;background:white;'+(pass?'pointer-events:none':'');
            document.body.append(m);
          };
          if(test==='initial-cover')mask();
          a.onclick=e=>{if(e.isTrusted)commits++};
          b.onclick=e=>{if(e.isTrusted&&commits===1){commits++;if(test!=='bad-status')s.textContent='Done';}};
          a.onpointerdown=e=>{
            if(test==='capture'||test==='broken-capture') a.setPointerCapture(e.pointerId);
            if(test==='motion'||test==='broken-capture')a.style.marginLeft='5px';
            if(test==='early-status')s.textContent='Done';
            if(test==='changed-id')a.id='other';
            if(test==='swap')a.replaceWith(a.cloneNode(true));
            if(test==='mask')mask();
            if(test==='fake')a.click();
            if(test==='disabled')a.disabled=true;
            if(test==='cancel')e.preventDefault();
          };
          a.onmousedown=()=>{
            if(test==='passthrough')mask(true);
            if(test==='replace-handler')a.onclick=()=>commits+=100;
          };
          a.onpointerup=()=>{
            if(test==='on-up')mask();
            if(test==='replace-on-up')a.replaceWith(a.cloneNode(true));
          };
          b.onpointerdown=()=>{
            if(test==='second-press')b.textContent='Changed';
            if(test==='second-mask')mask(true);
          };
        }""",case)
        row=ask(agent,page,goal,False,native=True,mode='preview' if case=='preview' else 'execute',
                grant=case!='no-grant',dry=case=='dry-run')
        audit,commits=page.evaluate('[audit, commits]')
        actual=[e for e in audit if e[0]=='click' and e[2]]
        assert commits==clicks==len(actual) and (row['status']=='SUCCESS')==ok,(case,audit,commits,row)
        assert [e[1] for e in actual]==['Review','Finish'][:clicks]
        if case in ('preview','no-grant','dry-run','initial-cover'):
            assert not audit,case
        if case=='fake':
            assert [e[2] for e in audit if e[0]=='click']==[False]
        if case=='bad-status':
            assert not row['receipt']['status_verified']
        if ok and clicks:
            assert [x[0] for x in audit]==['pointerdown','mousedown','pointerup','mouseup','click']*2
        yield dict(row,case=case,events=clicks,application_events=audit)


def transactions(args,stack):
    """Three business transitions. Evaluate four arms on identical starts.
    The intermediate state can be wrong even with a correct final value."""
    class Workflow(App):
        def on_open(self):
            # The only calls before Save are Draft and Review, in order.
            i=len(self.requests)-1
            assert 0<=i<2
            before=self.current()
            self.before.append(before)
            self.exports.append(json.loads(self.storage.read_bytes()))
            desired=self.states[i+1]
            case=self.case
            if case=='no-draft' and i==0 or case=='no-review' and i==1:
                return
            if case=='early-final' and i==0:
                self.commit(self.states[-1])
            elif case=='wrong-draft' and i==0 or case=='wrong-review' and i==1:
                self.commit(dict(desired,account='OTHER'))
            elif case=='wrong-field' and i==0:
                self.commit(dict(desired,audit='collateral'))
            elif case=='partial' and i==0:
                self.commit(dict(desired,revision=0))
            elif case=='wrong-export' and i==1:
                self.commit(desired,store=False)
            elif case=='wrong-sql' and i==0:
                self.commit(desired,export=False)
            elif case=='rollback' and i==0:
                self.commit(desired)
                self.schedule(.10,self.states[0])
            elif case=='delayed':
                self.schedule(.09,desired)
            elif case=='stale-plan' and i==0:
                self.commit(desired)
                self.binding.write_text('{}',encoding='utf8')
            else:
                self.commit(desired)

        def on_save(self):
            self.before.append(self.current())
            self.exports.append(json.loads(self.storage.read_bytes()))
            if self.case=='no-final':
                return
            self.commit(self.states[-1])
            if self.case=='rollback-final':
                self.schedule(.11,self.states[2])

    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-press-')))
    app=Workflow(root,stack)
    pw=stack.enter_context(sync_playwright())
    profile=root/'profile'
    context=pw.chromium.launch_persistent_context(profile,channel='msedge',headless=True,
        viewport=dict(width=560,height=360),device_scale_factor=1,
        args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
              '--disable-background-networking','--no-first-run'])
    stack.callback(context.close)
    page=context.pages[0]
    port=int((profile/'DevToolsActivePort').read_text().splitlines()[0])
    target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    print('Chromium',context.browser.version,'SQLite',sqlite3.sqlite_version,flush=True)
    html="""<!doctype html><style>button{width:130px;height:40px}</style>
      <button>Draft</button><button>Review</button><button>Save</button><p role="status">Ready</p>
      <script>
      window.eventsSeen=[];
      for (const [i,b] of [...document.querySelectorAll('button')].entries()) b.onclick=async e=>{
        eventsSeen.push([b.innerText,performance.now(),e.isTrusted,e.clientX,e.clientY]);
        if(!e.isTrusted)return;
        const r=await fetch(i===2?'/save':'/open',{method:'POST'});
        if(i===2) document.querySelector('p').textContent=await r.text();
      };
      </script>"""
    page.route(app.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    goal='Click button Draft, then click button Review, then click button Save, then verify status "Saved".'
    cases=['normal','delayed','wrong-draft','early-final','wrong-field','partial','no-draft','rollback',
           'wrong-sql','wrong-review','no-review','wrong-export','stale-plan','no-final','rollback-final','ui-missing']
    labels=['Draft','Review','Save']
    for arm in ('dom-staged','mouse-page','mouse-flat','mouse-staged'):
        agent=start(stack,'browserGoal.mjs',args.dist,port,target,*([app.database] if arm!='mouse-page' else []))
        assert receive(agent)['ready']
        missing=[]
        for case in cases:
            app.reset(case,42700,arm)
            app.before=[]
            app.exports=[]
            app.states=[dict(account=app.marker,revision=i,stage=stage,audit='preserved')
                        for i,stage in enumerate(['start','draft','review','saved'])]
            app.commit(app.states[0])
            def change(i,j):
                return [dict(pointer='/'+k,before=app.states[i][k],after=app.states[j][k])
                        for k in ('account','revision','stage')]
            options=dict(native=arm!='dom-staged',privateMarker=app.marker)
            if arm!='mouse-page':
                plan=dict(goal=goal,pageUrl=app.page,version=2,steps=[change(i,i+1) for i in range(3)])
                if arm=='mouse-flat':
                    plan=dict(goal=goal,pageUrl=app.page,version=1,changes=change(0,3))
                app.binding.write_text(encode(dict(plan,stateFile=str(app.storage))),encoding='utf8')
                options.update(binding=str(app.binding),plan=encode(plan))
            initial_plan=app.binding.read_bytes()
            page.goto(app.page)
            frame=digest(page.screenshot())
            row=ask(agent,page,goal,True,**options)
            app.drain()
            events=page.evaluate('eventsSeen')
            verify(row,events,options['native'])
            assert [e[0] for e in events]==labels[:len(events)]
            with app.mutex:
                requests=list(app.requests)
                oracle=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
                try:
                    persisted=json.loads(oracle.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                finally:
                    oracle.close()
                exported=json.loads(app.storage.read_bytes())
            assert not app.errors and requests==['/open','/open','/save'][:len(requests)]
            assert len(requests)==(len(events) if options['native'] else 0)
            banner=page.get_by_role('status').inner_text()=='Saved'
            correct_path=app.before==app.exports==app.states[:3]
            intact=app.binding.read_bytes()==initial_plan
            final=persisted==exported==app.states[-1]
            supported=final and correct_path and banner and intact
            success=row['status']=='SUCCESS'
            if arm=='mouse-staged':
                assert success==supported==(case in ('normal','delayed')),(case,row,requests)
                if case not in ('normal','delayed','ui-missing','no-final','rollback-final'):
                    assert '/save' not in requests,(case,row)
                last=case in ('normal','delayed','ui-missing','no-final','rollback-final')
                expected_requests=3 if last else 2 if case in ('wrong-review','wrong-export','no-review') else 1
                if len(requests)!=expected_requests:
                    missing.append(case)
                if success:
                    assert row['receipt']['downstream_verified']
                    assert len(row['receipt']['state_transition']['checkpoints'])==2
            elif arm=='mouse-page':
                assert success==banner
            else:
                assert not success
            yield dict(row,arm=arm,case=case,frame=frame,events=len(events),requests=len(requests),
                       saved='/save' in requests,banner=banner,plan_intact=intact,exact_path=correct_path,exact_final=final,supported=supported)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0
        assert not missing, ('Did not reach intervention',missing)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--root',type=Path)
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--native',action='store_true')
    mode=parser.add_mutually_exclusive_group(required=True)
    for option in ('public','timing','holdout','controls','transactions'):
        mode.add_argument('--'+option,action='store_true')
    args=parser.parse_args()
    if (args.public or args.timing or args.holdout) and not args.root:
        parser.error('supply --root for public tasks')
    with ExitStack() as stack,args.out.open('x',encoding='utf-8',newline='\n') as out:
        if args.transactions:
            rows=transactions(args,stack)
        else:
            agent,page=host(stack,args.dist)
            rows=controls(agent,page) if args.controls else public(args,agent,page)
        stats=Counter()
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            stats[row.get('arm',row.get('split','control')),row['status']]+=1
        if not args.transactions:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
        print(stats)


if __name__=='__main__':
    main()

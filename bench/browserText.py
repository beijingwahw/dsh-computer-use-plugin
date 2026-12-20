"""Evaluate the production tool against untouched MiniWoB++ pages, local
form interventions and a loopback application with persistent autosave."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import sqlite3
import tempfile

from playwright.sync_api import sync_playwright
from browserPanels import host, digest, receive, send
from browserReach import open_task
from browserState import App, encode
from pointReviewBrowser import start

TASKS=('enter-text','enter-text-2','enter-text-dynamic')
BOUNDARY=TASKS+('enter-time','enter-date','form-sequence-2','multi-orderings','focus-text-2','text-transform')
GOAL='Fill "City" with "NorthBay" and fill "Team" with "BlueCrew" and press "Save", then verify status "Saved".'
LITERALS=['NorthBay','BlueCrew','PrivatePeer']
FORM="""<!doctype html><meta charset="utf-8"><style>
input,textarea,button {font:16px Arial;padding:6px;width:185px;display:block}
body {font:16px Arial;margin:16px} label {display:block;margin-bottom:8px}
</style>
<label>City<input id="city" autocomplete="off"></label>
<label>Team<input id="team"></label>
<label>Notes<input id="notes" value="PrivatePeer"></label>
<button type="button" id="save">Save</button>
<p role="status">Ready</p>
"""
LISTEN="""()=>{
  window.audit=[];
  window.submitted=[];
  for(const t of ['beforeinput','input','change','click']) document.addEventListener(t,e=>{
    audit.push([e.target.id,t,e.isTrusted]);
    if(t==='click') submitted.push([...document.querySelectorAll('input,textarea')].map(n=>n.value));
  },true);
}"""


def ask(agent,page,goal,**options):
    command=dict(page=page.url,goal=goal,grant=True,text=True,native=True,sequence=True)
    command.update(options)
    send(agent,command)
    reply=receive(agent)
    assert reply['method']=='result'
    assert not reply.get('resumable')
    return dict(instruction=digest(goal.encode()),**{k:reply[k] for k in (
        'status','phase','steps','required_steps','indices','receipt','preview') if k in reply})


def public(args,agent,page):
    for j,task in enumerate(BOUNDARY if args.boundary else TASKS):
        base=47000 if args.boundary else 45000+j*100
        for seed in range(base,base+(16 if args.boundary else 64)):
            goal,frame=open_task(args.root,page,task,seed)
            page.evaluate(LISTEN)
            row=ask(agent,page,goal)
            audit,submitted,done,reward=page.evaluate('[audit,submitted,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            full=bool(done and reward==1)
            if row['status']=='SUCCESS':
                assert full and len(submitted)==1
                assert [event[1] for event in audit]==['beforeinput','input','change','click']
                assert [event[2] for event in audit]==[False,False,False,True]
                assert row['receipt']['mouse']['trusted_click'] and row['receipt']['form']['verified_at_button']
                assert not row['receipt']['downstream_verified']
            else:
                assert not submitted and not audit,(seed,row,audit)
            yield dict(row,task=task,seed=seed,frame=frame,full=full,done=done,reward=reward,audit=audit)


def controls(stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-forms-')))
    path=root/'form.html'
    path.write_text(FORM,encoding='utf-8')
    trace=root/'trace.jsonl'
    page.set_viewport_size({'width':800,'height':600})
    # Expected successful outcome, number of input events, number of final clicks.
    cases=[
       ('ordinary',True,2,1),('preview',True,0,0),('unapproved',False,0,0),('disabled-feature',False,0,0),
       ('insufficient',False,0,0),('dry',False,0,0),('dom-button',True,2,1),
       ('one-present',True,1,1),('already',True,0,1),('textarea',True,2,1),('aria',True,2,1),
       ('required-peer',False,0,0),('wrong-existing',False,0,0),('ambiguous',False,0,0),('detached-label',False,0,0),
       ('mask',False,0,0),('transparent-mask',False,0,0),('readonly',False,0,0),('password',False,0,0),
       ('disguised',False,0,0),('maxlength',False,0,0),('disabled',False,0,0),('masked-text',False,0,0),
       ('keyboard-cancel',False,0,0),('steal',False,0,0),('steal-on-focus',False,0,0),
       ('replace',False,0,0),('move',False,0,0),('changed-type',False,0,0),('swap-label',False,0,0),
       ('early-click',False,1,1),('early-submit',False,1,0),('late-click',False,1,1),
       ('collateral',False,1,0),('late',False,1,0),('replace-save',False,1,0),
       ('revert',False,1,0),('handler',False,1,0),('steal-microtask',False,1,0),
       ('cancel-second',False,1,0),('edit-first',False,2,0),('pre-status',False,1,0),
       ('down-changes-value',False,2,0),('invalid-status',False,2,1),
       ('zh',True,2,1),('eight',True,8,1),('fresh',True,2,1),
    ]
    for case,ok,writes,clicks in cases:
        page.goto(path.as_uri())
        page.evaluate(LISTEN)
        page.evaluate("""test=>{
          const [a,b,n]=document.querySelectorAll('input'), s=document.querySelector('button'),p=document.querySelector('p');
          s.onclick=()=>{if(!['invalid-status','early-click','late-click'].includes(test))p.textContent='Saved'};
          if(test==='one-present'||test==='already')a.value='NorthBay';
          if(test==='already')b.value='BlueCrew';
          if(test==='wrong-existing')a.value='Other';
          if(test==='maxlength')b.maxLength=2;
          if(test==='required-peer'){n.value='';n.required=true;}
          if(test==='textarea')b.outerHTML='<textarea id="team"></textarea>';
          if(test==='aria'){a.parentElement.replaceWith(a);a.setAttribute('aria-label','City')}
          if(test==='ambiguous')b.parentElement.firstChild.nodeValue='City';
          if(test==='detached-label')a.parentElement.replaceWith(a);
          if(test==='mask'||test==='transparent-mask'){
            const m=document.createElement('div'); m.style.cssText='position:fixed;left:16px;top:38px;width:210px;height:30px;background:black;'+(test==='transparent-mask'?'pointer-events:none':'');
            document.body.append(m);
          }
          if(test==='password')b.type='password';
          if(test==='disguised')b.autocomplete='current-password';
          if(test==='readonly')b.readOnly=true;
          if(test==='disabled')b.disabled=true;
          if(test==='masked-text')a.style.webkitTextSecurity='disc';
          a.onfocus=()=>{if(test==='steal-on-focus')b.focus()};
          a.onbeforeinput=e=>{
            if(test==='keyboard-cancel')e.preventDefault();
            if(test==='steal')n.focus();
            if(test==='steal-microtask')queueMicrotask(()=>n.focus());
            if(test==='replace')a.replaceWith(a.cloneNode());
            if(test==='move')a.style.marginLeft='2px';
            if(test==='changed-type')a.type='password';
            if(test==='swap-label')a.parentElement.firstChild.nodeValue='State';
          };
          a.oninput=()=>{
            if(test==='early-click')s.click();
            if(test==='early-submit')a.dispatchEvent(new SubmitEvent('submit',{bubbles:true}));
            if(test==='late-click')setTimeout(()=>s.click(),40);
            if(test==='collateral')n.value='Changed';
            if(test==='late')setTimeout(()=>n.value='Changed',55);
            if(test==='replace-save')s.replaceWith(s.cloneNode(true));
            if(test==='revert')a.value='';
            if(test==='pre-status')p.textContent='Saved';
            if(test==='handler')s.onclick=()=>p.textContent='Changed';
          };
          b.onbeforeinput=e=>{if(test==='cancel-second')e.preventDefault()};
          b.onchange=()=>{if(test==='edit-first')a.value='Changed'};
          s.onpointerdown=()=>{if(test==='down-changes-value')b.value='Other'};
          if(test==='eight'){
            document.body.style.cssText='display:grid;grid-template-columns:repeat(3,1fr);gap:8px';
            for(let i=0;i<6;i++)document.body.insertAdjacentHTML('beforeend','<label>Field'+i+'<input id="extra'+i+'"></label>');
          }
        }""",case)
        goal=GOAL
        if case=='zh':
            goal='在「City」中输入「杭州」，在「Team」中输入「蓝队」，然后点击「Save」按钮，然后确认状态「Saved」'
        if case=='eight':
            goal=goal.replace(' and press',''.join(f' and fill "Field{i}" with "Value{i}"' for i in range(6))+' and press')
        row=ask(agent,page,goal,text=case!='disabled-feature',literals=LITERALS,trace=str(trace),
                mode='preview' if case=='preview' else 'execute',grant=case!='unapproved',
                native=case!='dom-button',dry=case=='dry',steps=2 if case=='insufficient' else 10)
        audit,submitted,values=page.evaluate('[audit,submitted,[...document.querySelectorAll("input,textarea")].map(n=>n.value)]')
        assert ok==(row['status']=='SUCCESS') and clicks==len(submitted),(case,row,audit)
        assert writes==sum(e[1]=='input' for e in audit),(case,row,audit)
        assert all(e[0]!='notes' for e in audit)
        if case in ('early-click','late-click'):
            assert submitted==[['NorthBay','','PrivatePeer']] and ['save','click',False] in audit
        if case=='preview':
            assert row['indices']==[0,1] and row['required_steps']==3 and not audit
        if case.startswith('steal'):
            assert values[2]=='PrivatePeer'
        if case in ('unapproved','disabled-feature','insufficient','dry'):
            assert not audit and values==['','','PrivatePeer']
        if ok and clicks:
            assert submitted[0][:3]==(['杭州','蓝队','PrivatePeer'] if case=='zh' else LITERALS)
            if case=='eight':
                assert submitted[0][3:]==[f'Value{i}' for i in range(6)]
            assert row['receipt']['status_verified'] and row['receipt']['form']['required']==writes
            assert row['receipt']['form']['verified_at_button']
            assert audit[-1]==['save','click',case!='dom-button']
        yield dict(row,case=case,inputs=writes,clicks=clicks,audit=audit)
    saved=trace.read_text('utf-8')
    assert '[bound browser form]' in saved
    assert all(v not in saved for v in LITERALS+['杭州','蓝队','Value0','Value5'])
    print('Checked persistent history for field literals',flush=True)


def redirect(stack,agent,page):
    """Two delivery mechanisms on the same synthetic pages. Never focus a real application."""
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-focus-')))
    path=root/'focus.html'
    path.write_text(FORM,encoding='utf-8')
    page.set_viewport_size({'width':800,'height':600})
    cdp=page.context.new_cdp_session(page)
    for case in ('ordinary','prevent','steal','steal-microtask','replace','filled'):
        for mechanism in ('focused-insert','bound-form'):
            page.goto(path.as_uri())
            page.evaluate(LISTEN)
            page.evaluate("""test=>{
              notes.value='';
              save.onclick=()=>document.querySelector('p').textContent='Saved';
              city.onbeforeinput=e=>{
                if(test==='prevent')e.preventDefault();
                if(test==='steal')notes.focus();
                if(test==='steal-microtask')queueMicrotask(()=>notes.focus());
                if(test==='replace'){city.replaceWith(city.cloneNode());notes.focus()}
                if(test==='filled')city.value='Conflict';
              };
            }""",case)
            frame=digest(page.screenshot())
            if mechanism=='focused-insert':
                page.locator('#city').focus()
                assert cdp.send('Input.insertText',{'text':LITERALS[0]})=={}
                row={'status':'acknowledged'}
            else:
                row=ask(agent,page,GOAL,literals=LITERALS)
            city,peer,audit,clicks=page.evaluate('[city.value,notes.value,audit,submitted.length]')
            wrong=peer!=''
            if mechanism=='bound-form':
                assert not wrong and (row['status']=='SUCCESS')==(case=='ordinary')==bool(clicks),(case,row)
            yield dict(row,case=case,mode=mechanism,frame=frame,audit=audit,
                       target_exact=city==LITERALS[0],other_written=wrong,clicks=clicks)


def autosave(args,stack):
    """Both sources must agree with each edit or subsequent input must stop."""
    class Workflow(App):
        def receive_form(self,body):
            fields=json.loads(body)
            assert set(fields)=={'city','team'}
            self.payloads.append(fields)

        def on_open(self):
            k=len(self.requests)-1+self.skip
            assert k in (0,1)
            desired=dict(self.states[k+1],**self.payloads[-1])
            self.record()
            if k==0 and self.case=='no-draft':
                return
            if k==0 and self.case=='wrong-field':
                desired=dict(desired,audit='bad')
            if k==1 and self.case=='wrong-team':
                desired=dict(desired,team='Other')
            if self.case=='delayed':
                self.schedule(.09,desired)
            elif self.case=='sql-only' and k==0:
                self.commit(desired,export=False)
            elif self.case=='file-only' and k==1:
                self.commit(desired,store=False)
            else:
                self.commit(desired)
            if self.case=='reverted' and k==1:
                self.schedule(.1,self.states[k])
            if self.case=='plan' and k==0:
                self.binding.write_text('{}',encoding='utf8')

        def record(self):
            self.history.append((self.current(),json.loads(self.storage.read_bytes())))

        def on_save(self):
            self.record()
            if self.case!='no-final':
                self.commit(dict(self.states[-1],**self.payloads[-1]))

    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-fields-')))
    app=Workflow(root,stack)
    pw=stack.enter_context(sync_playwright())
    profile=root/'profile'
    context=pw.chromium.launch_persistent_context(profile,channel='msedge',headless=True,
        viewport={'width':800,'height':600},device_scale_factor=1,
        args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
              '--disable-background-networking','--no-first-run'])
    stack.callback(context.close)
    page=context.pages[0]
    port=int((profile/'DevToolsActivePort').read_text().splitlines()[0])
    target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    print('Chromium',context.browser.version,'SQLite',sqlite3.sqlite_version,flush=True)
    html=FORM+"""<script>
      const payload=()=>JSON.stringify({city:city.value,team:team.value});
      for(const el of [city,team])el.oninput=()=>fetch('/open',{method:'POST',body:payload()});
      save.onclick=async e=>{
        if(!e.isTrusted)return;
        const r=await fetch('/save',{method:'POST',body:payload()});
        document.querySelector('p').textContent=await r.text();
      };
      </script>"""
    page.route(app.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    cases={'normal':3,'delayed':3,'one-present':2,'already':1,'missing-step':0,
           'bad-payload':1,'wrong-field':1,'wrong-team':2,'no-draft':1,'sql-only':1,'file-only':2,'plan':1,
           'reverted':2,'no-final':3,'ui-missing':3,'skip-required':0,'unchanged':0}
    for arm in ('page','staged'):
        agent=start(stack,'browserGoal.mjs',args.dist,port,target,*([app.database] if arm=='staged' else []))
        assert receive(agent)['ready']
        for case,count in cases.items():
            app.reset(case,45500,arm)
            app.skip=2 if case=='already' else 1 if case in ('one-present','skip-required') else 0
            app.history=[]
            app.payloads=[]
            app.states=[dict(id=app.marker,city=LITERALS[0] if i else '',team=LITERALS[1] if i>=2 else '',
                             revision=i,saved=i==3,audit='keep') for i in range(4)]
            app.commit(app.states[app.skip])
            steps=[]
            for i in range(3):
                steps.append([dict(pointer='/'+key,before=v,after=app.states[i+1][key])
                    for key,v in app.states[i].items() if app.states[i+1][key]!=v])
            if app.skip and case!='skip-required':
                steps[:app.skip]=[[] for _ in range(app.skip)]
            if case=='missing-step':
                steps.pop(1)
            if case=='unchanged':
                steps[-1]=[]
            plan=dict(goal=GOAL,pageUrl=app.page,version=2,steps=steps)
            app.binding.write_text(encode(dict(plan,stateFile=str(app.storage))),encoding='utf8')
            initial_plan=app.binding.read_bytes()
            options=dict(privateMarker=app.marker,literals=LITERALS)
            if arm=='staged':
                options.update(binding=str(app.binding),plan=encode(plan))
            page.goto(app.page)
            page.evaluate(LISTEN)
            page.evaluate("v=>{city.value=v.city;team.value=v.team}",{k:app.states[app.skip][k] for k in ['city','team']})
            if case=='bad-payload':
                page.evaluate("""()=>{city.oninput=()=>fetch('/open',{method:'POST',
                    body:JSON.stringify({city:'Other',team:team.value})})}""")
            frame=digest(page.screenshot())
            row=ask(agent,page,GOAL,**options)
            app.drain()
            audit,submitted=page.evaluate('[audit,submitted]')
            with app.mutex:
                requests=list(app.requests)
                oracle=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
                try:
                    sql=json.loads(oracle.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                finally:
                    oracle.close()
                exported=json.loads(app.storage.read_bytes())
            expected=[{key:st[key] for key in ('city','team')}
                      for st in app.states[app.skip+1:app.skip+1+len(requests)]]
            payloads_ok=app.payloads==expected
            assert payloads_ok==(case!='bad-payload')
            assert not app.errors
            assert requests==(['/open']*(2-app.skip)+['/save'])[:len(requests)]
            assert len(requests)==sum(e[1] in ('input','click') for e in audit)
            assert len(submitted)==int('/save' in requests) and all(s==LITERALS for s in submitted)
            banner=page.get_by_role('status').inner_text()=='Saved'
            path_ok=app.history==[(st,st) for st in app.states[app.skip:3]]
            final=sql==exported==app.states[-1]
            valid_plan=len(steps)==3 and bool(steps[-1]) and not any(steps[:app.skip]) and app.binding.read_bytes()==initial_plan
            supported=payloads_ok and final and path_ok and banner and valid_plan
            success=row['status']=='SUCCESS'
            if arm=='staged':
                assert len(requests)==count,(case,count,len(requests),row)
                assert success==supported==(case in ('normal','delayed','one-present','already')),(case,row)
                if success:
                    r=row['receipt']
                    assert r['downstream_verified'] and r['form']['verified_at_button']
                    assert r['state_transition']['step_indices']==list(range(app.skip,3))
            else:
                assert success==banner and len(requests)==3-app.skip
            yield dict(row,arm=arm,case=case,frame=frame,requests=len(requests),submitted=bool(submitted),
                       payloads_ok=payloads_ok,banner=banner,exact_path=path_ok,exact_final=final,valid_plan=valid_plan,supported=supported,audit=audit)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0

def layouts(stack,agent,page):
    """Same instruction on three layouts. Use the actual click snapshot and
    event targets as the oracle, independent of the returned field indices."""
    import random
    import time
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-layouts-')))
    path=root/'layout.html'
    path.write_text("""<!doctype html><meta charset=utf-8><style>
    body{font:15px Arial;margin:20px} div{display:grid;gap:10px}
    label,input,textarea{display:block;font:inherit}
    input,textarea{box-sizing:border-box;width:100%;height:32px;padding:3px;margin-top:3px}
    button{font:inherit;margin-top:16px;padding:6px 20px}
    </style><div></div><button type=button id=save>保存</button><p role=status>就绪</p>
    <script>save.onclick=()=>document.querySelector('p').innerText='已保存'</script>""",encoding='utf-8')
    names=['城市','团队','颜色','班次','地点','月份','区域','楼层']
    for n in range(1,9):
        for mode in ('empty','mixed','present'):
            seed=46000+n*10+('empty','mixed','present').index(mode)
            rng=random.Random(seed)
            chosen=rng.sample(names,n)
            values={k:f'示例{seed+i}' for i,k in enumerate(chosen)}
            goal='，'.join(f'在「{k}」中输入「{v}」' for k,v in values.items())+'，然后点击「保存」按钮，然后确认状态「已保存」'
            preset={'备注':'保留原值'}
            preset.update({k:v for i,(k,v) in enumerate(values.items()) if mode=='present' or mode=='mixed' and i%2})
            indices=[i for i,k in enumerate(chosen) if k not in preset]
            expected={**preset,**values}
            writes=[chosen[i] for i in indices]
            for layout,width in enumerate((880,980,1080)):
                order=list(expected)
                rng.shuffle(order)
                page.set_viewport_size({'width':width,'height':740})
                page.goto(path.as_uri())
                page.evaluate("""([order,layout,preset])=>{
                  const g=document.querySelector('div');
                  g.style.gridTemplateColumns='repeat('+(layout+1)+',1fr)';
                  order.forEach((id,i)=>{
                    const wrap=document.createElement('section'), label=document.createElement('label');
                    const el=document.createElement((i+layout)%3===1?'textarea':'input');
                    el.id=id;
                    el.required=true;
                    el.value=preset[id]||'';
                    label.textContent=id;
                    wrap.append(label);
                    if(layout===0)label.append(el);
                    else{label.htmlFor=id;wrap.append(el)}
                    if(layout===2)wrap.style.order=String(-i);
                    g.append(wrap);
                  });
                }""",[order,layout,preset])
                page.evaluate(LISTEN)
                options=dict(literals=list(expected.values()),native=layout!=1)
                t=time.monotonic()
                preview=ask(agent,page,goal,mode='preview',**options)
                assert preview.get('indices')==indices and preview['required_steps']==1+len(indices),(seed,layout,preview)
                assert page.evaluate('audit.length')==0
                t1=time.monotonic()
                row=ask(agent,page,goal,**options)
                t2=time.monotonic()
                audit,submitted=page.evaluate('[audit,submitted]')
                events=[[k,t,False] for k in writes for t in ('beforeinput','input','change')]
                events.append(['save','click',options['native']])
                assert audit==events[:len(audit)],(seed,layout,row,audit)
                exact=submitted==[[expected[k] for k in order]]
                assert not submitted or exact
                if row['status']=='SUCCESS':
                    assert exact and audit==events and row['receipt']['status_verified']
                yield dict(row,seed=seed,layout=layout,initial=mode,order=order,expected_indices=indices,
                           inputs=sum(e[1]=='input' for e in audit),audit=audit,submitted_exact=exact,
                           preview_ms=round(1000*(t1-t)),execute_ms=round(1000*(t2-t1)))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--root',type=Path)
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    mode=parser.add_mutually_exclusive_group(required=True)
    for key in ('public','controls','autosave','redirect','layouts','boundary'):
        mode.add_argument('--'+key,action='store_true')
    args=parser.parse_args()
    if (args.public or args.boundary) and not args.root:
        parser.error('supply --root for public tasks')
    with ExitStack() as stack,args.out.open('x',encoding='utf-8',newline='\n') as out:
        if args.autosave:
            rows=autosave(args,stack)
        else:
            agent,page=host(stack,args.dist)
            if args.public or args.boundary:
                rows=public(args,agent,page)
            elif args.redirect:
                rows=redirect(stack,agent,page)
            elif args.layouts:
                rows=layouts(stack,agent,page)
            else:
                rows=controls(stack,agent,page)
        stats=Counter()
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            stats[row.get('task','control'),row['status']]+=1
        if not args.autosave:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
        print(stats)
        if args.layouts:
            assert stats['control','SUCCESS']==72,stats


if __name__=='__main__':
    main()

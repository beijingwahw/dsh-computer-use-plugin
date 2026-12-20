"""Production browser goals on the original scope check, new held-out
seeds, and local interventions. Collect events and page rewards independently."""
import argparse
from collections import Counter
from contextlib import ExitStack
import json
from pathlib import Path
import re
import tempfile
import time

from browserPanels import host, digest
from browserReach import open_task
from browserText import ask, BOUNDARY

WATCH="""()=>{
 window.audit=[]; window.snapshots=[];
 for(const t of ['focus','blur','beforeinput','input','change','click'])document.addEventListener(t,e=>{
   audit.push([e.target.id,t,e.isTrusted]);
   if(t==='click')snapshots.push([...document.querySelectorAll('input,textarea,select')].map(n=>n.value));
 },true)
}"""

def public(args,agent,page):
    tasks=BOUNDARY if args.boundary else ('enter-date','enter-time','focus-text','focus-text-2')
    seeds=range(47000,47016) if args.boundary else range(48100,48164)
    for task in tasks:
        for seed in seeds:
            goal,frame=open_task(args.root,page,task,seed)
            page.evaluate(WATCH)
            started=time.monotonic()
            row=ask(agent,page,goal,typed=True,focus=True,dateOrder='mdy')
            elapsed=round(1000*(time.monotonic()-started))
            audit,snapshots,done,reward=page.evaluate('[audit,snapshots,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            full=bool(done and reward==1)
            success=row['status']=='SUCCESS'
            focus=task.startswith('focus-text')
            writes=[e for e in audit if e[1] not in ('focus','blur')]
            if success:
                receipt=row['receipt']
                assert full and not receipt['downstream_verified'],(task,seed,row,audit,reward)
                if focus:
                    ordinal=re.search(r'(\d+)(?:st|nd|rd|th)',goal)
                    target='tt'+(ordinal[1] if ordinal else '')
                    assert audit==[[target,'focus',True],[target,'blur',True]] and not snapshots
                    assert receipt['focus']==dict(mode='event',retention='released')
                else:
                    assert len(snapshots)==1 and receipt['form']['verified_at_button']
                    assert receipt['mouse']['trusted_click']
                    assert writes==[['tt',e,False] for e in ('beforeinput','input','change')]+[['subbtn','click',True]]
                    if task=='enter-date':
                        from datetime import datetime
                        assert snapshots==[[datetime.strptime(goal.split()[1],'%m/%d/%Y').date().isoformat()]]
                    if task=='enter-time':
                        assert snapshots==[[goal.split()[1]]]
            yield dict(row,task=task,seed=seed,frame=frame,audit=audit,done=done,reward=reward,
                       full=full,execute_ms=elapsed,observed_submissions=len(snapshots))


HTML="""<!doctype html><meta charset=utf-8><style>
body{font:16px Arial;margin:20px}
label{display:block;margin-bottom:8px}input,button,select{display:block;font:inherit;width:240px;padding:5px}
</style>
<label>Arrival<input id=arrival type=date min=2028-02-10 max=2028-03-10 required></label>
<label>Hour<input id=hour type=time step=600 required></label>
<label>Quantity<input id=qty type=number min=0 max=20 step=0.25 required></label>
<label>Zone<select id=zone required><option value="" disabled selected>Choose</option><option value="zBlue">BlueSector</option><option value="zRed">RedSector</option></select></label>
<label>Note<input id=note></label>
<label>Month<input id=month type=month></label>
<label>Slot<input id=slot type=datetime-local></label>
<label>Memo<input id=memo value="KeepMemo"></label>
<button id=save type=button>Save</button><p role=status>Ready</p>
<script>save.onclick=()=>document.querySelector('p').textContent='Saved'</script>"""

GOAL=('Fill date "Arrival" with "2028-02-29" and fill time "Hour" with "2:40 PM" and '
      'fill number "Quantity" with "12.25" and select "Zone" option "BlueSector" with value "zBlue" '
      'and fill "Note" with "VisitorTag" and fill month "Month" with "2028-05" and '
      'fill datetime-local "Slot" with "2028-05-01 15:34" and press "Save", then verify status "Saved".')
ZH=('在「Arrival」中输入日期「2028年2月29日」，在「Hour」中输入时间「14:40」，在「Quantity」中输入数字「12.25」，'
    '在「Zone」中选择「BlueSector」值为「zBlue」，在「Note」中输入「VisitorTag」，在「Month」中输入月份「2028-05」，'
    '在「Slot」中输入日期时间「2028-05-01 15:34」，然后点击「Save」按钮，然后确认状态「Saved」')
VALUES=['2028-02-29','14:40','12.25','zBlue','VisitorTag','2028-05','2028-05-01T15:34','KeepMemo']
KINDS=['date','time','number','select','textbox','month','datetime-local']
IDS=['arrival','hour','qty','zone','note','month','slot']


def forms(stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-domain-')))
    path=root/'fields.html'
    path.write_text(HTML,encoding='utf-8')
    page.set_viewport_size(dict(width=900,height=800))
    trace=root/'trace.jsonl'
    cases={'normal':7,'dom':7,'zh':7,'prefilled':4,'already':0,'external-label':7,'shuffled':7,
           'preview':0,'disabled':0,'unapproved':0,'steps':0,'type':0,'invalid-date':0,
           'partial-date':0,'partial-number':0,'too-late':0,'off-step':0,'outside':0,
           'bad-option':0,'duplicate-value':0,'duplicate-name':0,'hidden':0,'disabled-option':0,
           'multiple':0,'wrong-present':0,'changed-value':1,'changed-step':1,'changed-type':1,'move-after':1,'resize-before':0,
           'option-replaced':1,'changed-name':1,'changed-min':1,'reverted':4,
           'option-cancel':3,'option-redirect':3,'peer':4,'before-commit':7,'no-status':7,'fresh':7}
    for case,writes in cases.items():
        page.goto(path.as_uri())
        page.evaluate("""([k,v])=>{
          const items=[arrival,hour,qty,zone,note,month,slot];
          const blue=zone.options[1];
          if(k==='prefilled')for(const i of [1,3,6])items[i].value=v[i];
          if(k==='already')items.forEach((e,i)=>e.value=v[i]);
          if(k==='external-label'){
            const label=zone.parentElement;label.htmlFor=zone.id;label.after(zone);
          }
          if(k==='shuffled')items.forEach(e=>document.body.prepend(e.parentElement));
          if(k==='type')arrival.type='text';
          if(k==='too-late')slot.max='2028-04-30T12:00';
          if(k==='off-step')hour.step='900';
          if(k==='outside')qty.max='12';
          if(k==='bad-option')blue.value='zUnrelated';
          if(k==='duplicate-value')zone.options[2].value=blue.value;
          if(k==='duplicate-name')zone.options[2].text=blue.text;
          if(k==='hidden')blue.hidden=true;
          if(k==='disabled-option')blue.disabled=true;
          if(k==='multiple')zone.multiple=true;
          if(k==='wrong-present')zone.value='zRed';
          if(k==='resize-before')arrival.onbeforeinput=()=>arrival.style.height='14px';
          arrival.oninput=()=>{
            if(k==='move-after'){
              const y=save.getBoundingClientRect().y;
              save.style.transform='translateY(2px)';
              window.delta=save.getBoundingClientRect().y-y;
            }
            if(k==='changed-value')blue.value='other';
            if(k==='changed-step')qty.step='0.5';
            if(k==='changed-type')month.type='text';
            if(k==='option-replaced')blue.replaceWith(blue.cloneNode(true));
            if(k==='changed-name')blue.text='other';
            if(k==='changed-min')month.min='2029-01';
          };
          zone.onbeforeinput=e=>{
            if(k==='option-cancel')e.preventDefault();
            if(k==='option-redirect')memo.focus();
          };
          zone.onchange=()=>{
            if(k==='reverted')zone.value='';
            if(k==='peer')memo.value='other';
          };
          if(k==='before-commit')save.onpointerdown=()=>hour.value='18:00';
          if(k==='no-status')save.onclick=()=>{};
        }""",[case,VALUES])
        if case in ('partial-date','partial-number'):
            n=page.locator('#arrival' if case=='partial-date' else '#qty')
            n.focus()
            page.keyboard.press('1' if case=='partial-date' else '-')
            assert n.evaluate("e=>e.validity.badInput && !e.value")
        page.evaluate(WATCH)
        before=page.evaluate("[...document.querySelectorAll('select,input')].map(n=>n.value)")
        options=dict(typed=case!='disabled',grant=case!='unapproved',native=case!='dom',steps=7 if case=='steps' else 9,
                     literals=VALUES[:2]+VALUES[3:]+['BlueSector'],trace=str(trace))
        goal=ZH if case=='zh' else GOAL.replace('2028-02-29','2027-02-29') if case=='invalid-date' else GOAL
        row=ask(agent,page,goal,mode='preview' if case=='preview' else 'execute',**options)
        audit,snapshots,after=page.evaluate("[audit,snapshots,[...document.querySelectorAll('select,input')].map(n=>n.value)]")
        positive=case in ('normal','dom','zh','prefilled','already','external-label','shuffled','fresh')
        indices=[i for i in range(7) if not(case=='prefilled' and i in (1,3,6))][:writes]
        assert (row['status']=='SUCCESS')==(positive or case=='preview'),(case,row,audit)
        assert [e[0] for e in audit if e[1]=='input']==[IDS[i] for i in indices],(case,row,audit)
        assert len(snapshots)==int(positive or case=='no-status'),(case,row,audit)
        if snapshots:
            assert audit[-1]==['save','click',case!='dom']
            assert snapshots[0]==(VALUES[6::-1]+VALUES[7:] if case=='shuffled' else VALUES)
        if case=='move-after':
            assert page.evaluate('window.delta')==2
        if case=='preview':
            assert row['indices']==list(range(7)) and row['required_steps']==8
        if writes==0 and not positive:
            assert before==after
            if case=='resize-before':
                assert audit==[['arrival','focus',True],['arrival','beforeinput',False]]
            else:
                assert not audit,(case,audit)
        if positive:
            f=row['receipt']['form']
            assert f['field_types']==KINDS and f['input']=='dom_fields' and f['verified_at_button']
            assert [e['index'] for e in f['edits']]==indices and f['preserved']==7-writes
        yield dict(row,case=case,inputs=writes,clicks=len(snapshots),audit=audit)
    saved=trace.read_text(encoding='utf-8')
    assert all(v not in saved for v in VALUES[:2]+VALUES[3:]+['BlueSector'])


def focusing(stack,agent,page):
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-focus-')))
    path=root/'focus.html'
    path.write_text("""<!doctype html><meta charset=utf-8><style>
    input{width:100px;padding:6px;margin:8px;display:block}
    </style><input id=a><input id=b><input id=c>
    <p>FOCUS WEB HELD: "Textbox 2"</p>""",encoding='utf8')
    page.set_viewport_size(dict(width=750,height=500))
    for case in ('held','row','named','zh','preview','off','unapproved','reverse','split','duplicate','moved',
                 'release','release-held','focus-other','transient','event-only','spoof','mutation','submit','timeout',
                 'existing','password','covered','order','no-target','fresh'):
        page.goto(path.as_uri())
        page.evaluate("""k=>{
          if(k==='named'||k==='duplicate')b.setAttribute('aria-label','Row');
          if(k==='duplicate')c.setAttribute('aria-label','Row');
          if(k==='row')document.querySelectorAll('input').forEach(e=>e.style.display='inline');
          if(k==='reverse'){document.body.style='display:flex;flex-direction:column-reverse'}
          if(k==='split')b.style.marginLeft='200px';
          if(k==='order')b.tabIndex=2;
          if(k==='password')a.type='password';
          if(k==='existing')a.focus();
          if(k==='covered')document.body.insertAdjacentHTML('beforeend','<div style="background:black;position:fixed;left:10px;top:45px;width:180px;height:42px"></div>');
          b.onfocus=()=>{
            if(k==='release'||k==='release-held')b.blur();
            if(k==='focus-other')c.focus();
            if(k==='transient'){c.focus();c.blur();}
            if(k==='spoof')c.dispatchEvent(new FocusEvent('focus'));
            if(k==='event-only')b.dispatchEvent(new Event('input',{bubbles:true}));
            if(k==='mutation')a.value='Changed';
            if(k==='submit')b.dispatchEvent(new SubmitEvent('submit',{bubbles:true}));
            if(k==='timeout')setTimeout(()=>b.blur(),50);
            if(k==='moved')b.style.marginLeft='40px';
          }
        }""",case)
        page.evaluate(WATCH)
        goal='Focus the 2nd textbox.'
        if case in ('named','duplicate'):
            goal='Focus the "Row" textbox.'
        if case=='zh':
            goal='聚焦第2个输入框'
        if case in ('release','transient'):
            goal='Focus into the 2nd input textbox.'
        if case=='no-target':
            goal='Focus the 4th textbox.'
        row=ask(agent,page,goal,focus=case!='off',grant=case!='unapproved',
                mode='preview' if case=='preview' else 'execute')
        audit,active=page.evaluate('[audit,document.activeElement.id]')
        positive=case in ('held','row','named','zh','preview','release','fresh')
        assert (row['status']=='SUCCESS')==positive,(case,row,audit)
        if case in ('preview','off','unapproved','reverse','split','duplicate','existing','password','covered','order','no-target'):
            assert not audit,(case,audit)
        else:
            assert audit[0]==['b','focus',True] and sum(e[:2]==['b','focus'] for e in audit)==1
        assert not any(e[1] in ('beforeinput','change','click') for e in audit)
        if positive and case!='preview':
            assert active==('' if case=='release' else 'b')
            assert row['receipt']['focus']['retention']==('released' if case=='release' else 'held')
        yield dict(row,case=case,audit=audit,active=active)


def same_page(args,stack,agent,page):
    """Additional direct comparisons. Reuse ONLY after the baseline refused
    with zero inputs, same document, same values, focus, geometry and task."""
    from browserPanels import receive
    from browserReach import snapshot
    from pointReviewBrowser import start
    port,target=agent.args[-2:]
    old=start(stack,'browserGoal.mjs',args.previous,port,target)
    assert receive(old)['ready']
    observe="""()=>[core.getUtterance(),document.activeElement.id,window.scrollX,window.scrollY,
      [...document.querySelectorAll('input,button')].map(n=>{
        const r=n.getBoundingClientRect();
        return [n.id,n.type,n.value,r.x,r.y,r.width,r.height,n.disabled];
      })]"""
    for task in ('enter-date','enter-time','focus-text-2','focus-text'):
        for seed in [*range(47000,47016),*range(48100,48164)]:
            goal,frame=open_task(args.root,page,task,seed)
            page.evaluate(WATCH)
            origin=page.evaluate(observe)
            page.evaluate('window.originals=[...document.querySelectorAll("input,button")]')
            prior=ask(old,page,goal,typed=True,focus=True,dateOrder='mdy')
            assert prior['status']=='FAILED' and not page.evaluate('audit.length || WOB_DONE_GLOBAL')
            assert origin==page.evaluate(observe)
            assert page.evaluate("originals.every((n,i)=>n===document.querySelectorAll('input,button')[i])")
            second=snapshot(page)
            assert origin==page.evaluate(observe)
            row=ask(agent,page,goal,typed=True,focus=True,dateOrder='mdy')
            audit,done,reward=page.evaluate('[audit,WOB_DONE_GLOBAL,WOB_RAW_REWARD_GLOBAL]')
            full=bool(done and reward==1)
            if row['status']=='SUCCESS':
                assert full and row['receipt']['event']=='observed'
                if task.startswith('focus-'):
                    idx=re.search(r'(\d+)(?:st|nd|rd|th)',goal)
                    name='tt'+(idx[1] if idx else '')
                    assert audit==[[name,'focus',True],[name,'blur',True]]
                else:
                    assert row['receipt']['form']['verified_at_button'] and row['receipt']['mouse']['trusted_click']
                    assert [e[1] for e in audit if e[1] not in ('focus','blur')]==['beforeinput','input','change','click']
            yield dict(row,task=task,seed=seed,frame=frame,second=second,audit=audit,full=full,
                       previous=prior['status'],previous_events=0,same_controls=True)
    old.stdin.close()
    assert old.wait(timeout=10)==0


def persistence(args,stack):
    """Inspect real loopback delivery, including canonical values and the
    submitted option code. Check exact state *before* each subsequent POST."""
    from browserState import App, encode
    from browserPanels import receive
    from pointReviewBrowser import start
    from playwright.sync_api import sync_playwright
    import sqlite3

    class Records(App):
        def receive_form(self,body):
            data=json.loads(body)
            assert list(data)==['arrival','hour','qty','zone']
            self.received.append(data)
            self.history.append((self.current(),json.loads(self.storage.read_bytes())))

        def on_open(self):
            pos=len(self.requests)-1
            record=dict(self.states[0],**self.received[-1])
            if self.case=='next-day' and pos==0:
                record['arrival']='2028-03-01'
            if self.case=='rounded' and pos==2:
                record['qty']='12'
            if self.case=='stale' and pos==1:
                return
            if self.case=='unexpected' and pos==2:
                record['memo']='Other'
            if self.case=='delayed':
                self.schedule(.1,record)
            else:
                self.commit(record,export=self.case!='db-only' or pos!=1,store=self.case!='file-only' or pos!=2)

        def on_save(self):
            if self.case!='no-final':
                self.commit(dict(self.states[0],**self.received[-1],saved=True))

    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-typed-')))
    app=Records(root,stack)
    pw=stack.enter_context(sync_playwright())
    profile=root/'profile'
    context=pw.chromium.launch_persistent_context(profile,channel='msedge',headless=True,
        viewport={'width':900,'height':800},device_scale_factor=1,
        args=['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
              '--disable-background-networking','--no-first-run'])
    stack.callback(context.close)
    page=context.pages[0]
    port=int((profile/'DevToolsActivePort').read_text().splitlines()[0])
    target=context.new_cdp_session(page).send('Target.getTargetInfo')['targetInfo']['targetId']
    print('Chromium',context.browser.version,'SQLite',sqlite3.sqlite_version,flush=True)
    html=HTML+"""<script>
      const data=()=>({arrival:arrival.value,hour:hour.value,qty:qty.value,zone:zone.value});
      const post=(url,content)=>fetch(url,{method:'POST',body:JSON.stringify(content)});
      for(const el of [arrival,hour,qty,zone])el.oninput=()=>post('/open',data());
      save.onclick=async e=>{
        if(!e.isTrusted)return;
        const response=await post('/save',data());
        document.querySelector('p').textContent=await response.text();
      };
    </script>"""
    page.route(app.page,lambda r:r.fulfill(body=html,content_type='text/html',headers={
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"}))
    goal=GOAL.split(' and fill "Note"')[0]+' and press "Save", then verify status "Saved".'
    cases={'normal':5,'delayed':5,'prefilled':4,'next-day':1,'ampm':2,'rounded':3,'caption':4,
           'stale':2,'unexpected':3,'db-only':2,'file-only':3,'no-final':5,'ui-missing':5,'bad-plan':0}
    for arm in ('page','staged'):
        agent=start(stack,'browserGoal.mjs',args.dist,port,target,*([app.database] if arm=='staged' else []))
        assert receive(agent)['ready']
        for case,limit in cases.items():
            app.reset(case,49817,arm)
            app.history=[]
            app.received=[]
            page.goto(app.page)
            page.evaluate("""k=>{
              if(k==='ampm')hour.oninput=()=>post('/open',{...data(),hour:'02:40'});
              if(k==='caption')zone.oninput=()=>post('/open',{...data(),zone:zone.selectedOptions[0].label});
              if(k==='prefilled')hour.value='14:40';
            }""",case)
            page.evaluate(WATCH)
            frame=digest(page.screenshot())
            initial=dict(id=app.marker,saved=False,memo='keep',arrival='',hour='14:40' if case=='prefilled' else '',qty='',zone='')
            app.commit(initial)
            app.states=[initial]
            steps=[]
            indices=[]
            for i,(name,value) in enumerate(zip(IDS[:4]+['saved'],VALUES[:4]+[True])):
                before=app.states[-1][name]
                if value==before:
                    steps.append([])
                    continue
                steps.append([dict(pointer='/'+name,before=before,after=value)])
                indices.append(i)
                app.states.append(dict(app.states[-1],**{name:value}))
            if case=='bad-plan':
                steps[3][0]['before']='BlueSector'
            plan=dict(version=2,goal=goal,pageUrl=app.page,steps=steps)
            app.binding.write_text(encode(dict(plan,stateFile=str(app.storage))),encoding='utf8')
            options=dict(typed=True,privateMarker=app.marker,literals=[VALUES[0],VALUES[1],VALUES[3],'BlueSector'])
            if arm=='staged':
                options.update(plan=encode(plan),binding=str(app.binding))
            row=ask(agent,page,goal,**options)
            app.drain()
            events=page.evaluate('audit')
            with app.mutex:
                requests=list(app.requests)
                exported=json.loads(app.storage.read_bytes())
                reader=sqlite3.connect(app.database.as_uri()+'?mode=ro',uri=True)
                try:
                    sql=json.loads(reader.execute('SELECT body FROM workspace WHERE id=1').fetchone()[0])
                finally:
                    reader.close()
            assert not app.errors and requests==(['/open']*(len(indices)-1)+['/save'])[:len(requests)]
            assert len(requests)==sum(e[1] in ('input','click') for e in events)
            assert [e[0] for e in events if e[1]=='input']==[IDS[i] for i in indices[:len(requests)] if i<4]
            banner=page.get_by_role('status').inner_text()=='Saved'
            ok=row['status']=='SUCCESS'
            final=sql==exported==app.states[-1]
            path=app.history==[(s,s) for s in app.states[:-1]]
            expected=[{k:st[k] for k in IDS[:4]} for st in app.states[1:1+len(requests)]]
            payloads=app.received==expected
            assert payloads==(case not in ('ampm','caption'))
            supported=payloads and final and path and banner and case!='bad-plan'
            if arm=='staged':
                assert len(requests)==limit and ok==supported==(case in ('normal','delayed','prefilled')),(case,row,events)
                if ok:
                    assert row['receipt']['downstream_verified']
                    assert row['receipt']['state_transition']['step_indices']==indices
            else:
                assert ok==banner and len(requests)==len(indices),(case,row)
            yield dict(row,case=case,arm=arm,frame=frame,events=events,requests=len(requests),
                       submitted='/save' in requests,exact_final=final,exact_history=path,
                       banner=banner,exact_payloads=payloads,supported=supported)
        agent.stdin.close()
        assert agent.wait(timeout=10)==0


def calendar(stack,agent,page):
    """Replay identical slash instructions with three explicit host policies.
    No conversion code from the plugin is used by the oracle."""
    from datetime import datetime
    root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='dsh-calendar-')))
    path=root/'calendar.html'
    path.write_text("""<!doctype html><meta charset=utf-8>
    <style>input,button{padding:6px;font:16px Arial;width:165px}</style>
    <input type=date required id=day><button id=submit type=button>Submit</button>""",encoding='utf8')
    # The first ten dates exercise independent host policies. The next
    # twenty runs isolate inline baseline shifts and flex/grid resizing.
    geometry="""()=>[day,submit].map(el=>{
        const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]
    })"""
    for i,day in enumerate(['02/04/2028','12/01/1999','01/12/2000','02/29/2000','29/02/2000',
                            '02/29/1900','13/13/2016','31/04/2032','09/09/2026','00/06/2037']+['02/04/2028']*20):
        goal=f'Enter {day} as the date and hit submit.'
        for order in (('','mdy','dmy') if i<10 else ('mdy',)):
            page.goto(path.as_uri())
            layout='normal'
            font=16
            if i>=10:
                layout=('inline','block','flex','grid')[(i-10)%4]
                font=(12,14,16,18,20)[(i-10)//4]
                page.add_style_tag(content=f'body{{display:{layout}}}input,button{{font-size:{font}px}}')
            before=page.evaluate(geometry)
            page.evaluate(WATCH)
            expected=None
            if order:
                try:
                    expected=datetime.strptime(day,'%m/%d/%Y' if order=='mdy' else '%d/%m/%Y').date().isoformat()
                except ValueError:
                    pass
            row=ask(agent,page,goal,typed=True,dateOrder=order,literals=[day]+([expected] if expected else []))
            audit,snapshots=page.evaluate('[audit,snapshots]')
            assert (row['status']=='SUCCESS')==bool(expected),(i,order,row,audit)
            if expected:
                assert snapshots==[[expected]] and row['receipt']['form']['verified_at_button']
            else:
                assert not snapshots and not audit
            yield dict(row,example=i,policy=order or 'unspecified',audited=bool(expected),audit=audit,
                       layout=layout,font=font,before=before,after=page.evaluate(geometry),
                       submitted_digest=digest(expected.encode()) if expected else None)
    # A valid native value also activates CSS :valid. A horizontal move,
    # an excessive vertical displacement, or a changed width must abort even
    # before the input event, although the setter has already taken effect.
    for j,rule in enumerate(('transform:translateX(1px)','transform:translateY(-9px)',
                             'width:167px','transform:translateY(9px)')):
        page.goto(path.as_uri())
        page.add_style_tag(content=f'input:valid + button{{{rule}}}')
        before=page.evaluate(geometry)
        page.evaluate(WATCH)
        goal='Enter 02/04/2028 as the date and hit submit.'
        row=ask(agent,page,goal,typed=True,dateOrder='mdy',literals=['02/04/2028','2028-02-04'])
        audit,snapshots=page.evaluate('[audit,snapshots]')
        assert row['status']=='FAILED' and row['receipt']['event']=='not_sent' and not snapshots
        assert audit==[['day','focus',True],['day','beforeinput',False]]
        assert page.locator('#day').input_value()=='2028-02-04'
        after=page.evaluate(geometry)
        assert before[1]!=after[1]
        yield dict(row,example=j+30,policy='mdy',audited=False,audit=audit,layout='css',rule=rule,
                   font=16,before=before,after=after,submitted_digest=None,changed_without_input=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--dist',type=Path,required=True)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--previous',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    mode=parser.add_mutually_exclusive_group(required=True)
    for key in ('boundary','heldout','forms','focus','paired','persistence','calendar'):
        mode.add_argument('--'+key,action='store_true')
    args=parser.parse_args()
    if args.paired and not args.previous:
        parser.error('supply --previous for direct comparisons')
    if (args.boundary or args.heldout or args.paired) and not args.root:
        parser.error('supply --root for MiniWoB++')
    with ExitStack() as stack,args.out.open('x',encoding='utf8',newline='\n') as out:
        if not args.persistence:
            agent,page=host(stack,args.dist)
        if args.persistence:
            rows=persistence(args,stack)
        elif args.calendar:
            rows=calendar(stack,agent,page)
        elif args.paired:
            rows=same_page(args,stack,agent,page)
        elif args.focus or args.forms:
            rows=(focusing if args.focus else forms)(stack,agent,page)
        else:
            rows=public(args,agent,page)
        stats=Counter()
        for row in rows:
            print(json.dumps(row,separators=(',',':')),file=out,flush=True)
            stats[row.get('task','control'),row['status']]+=1
        if not args.persistence:
            agent.stdin.close()
            assert agent.wait(timeout=10)==0
        print(stats)


if __name__=='__main__':
    main()
